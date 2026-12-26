import { describe, expect, it } from "vitest";
import { jobOrderProblems } from "../scripts/check-job-order.ts";
import { calledStandIn, STAND_INS, standIn } from "../scripts/generate-job-order.ts";
import { jobStarts, read } from "./helpers/releaseWorkflows";

// INF-17868, part of the captain-approved plan of INF-17854 ("how can we
// prevent them moving forward"): a stand-in of each release and batch job
// order runs on GitHub, so its conditions must decide as the source's do.

type Job = { needs?: string | string[]; if?: string };
type Result = "success" | "failure" | "skipped";

const require = (await import("node:module")).createRequire(import.meta.url);
const yaml = require(
  require.resolve("js-yaml", { paths: [require.resolve("electron-builder/package.json")] }),
) as { load: (input: string) => { jobs: Record<string, Job> } };

const needsOf = (job: Job) => [job.needs ?? []].flat();

/** A seeded generator (mulberry32), so every run tries the same cases. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 17868;
const CASES = 1000;

describe.each(STAND_INS)("the stand-in of $source", ({ source }) => {
  const text = read(`.github/workflows/${source}`);
  const real = yaml.load(text).jobs;
  const stand = yaml.load(standIn(source, text)).jobs;
  const ids = Object.keys(real).filter((id) => id !== "stop");
  // Every value a condition compares an output or an input with.
  const values = [
    "",
    // The attempt a batch's stop jobs compare the watch's with.
    "1",
    ...new Set(
      ids.flatMap((id) => [...String(real[id]?.if ?? "").matchAll(/'([^']*)'/g)].map((m) => m[1])),
    ),
  ];

  it("keeps every job but the stops, with its needs", () => {
    expect(Object.keys(stand).filter((id) => id !== "job-order-results")).toEqual(ids);
    for (const id of ids)
      expect(needsOf(stand[id] as Job), id).toEqual(
        needsOf(real[id] as Job).filter((need) => need !== "stop"),
      );
  });

  // With no job told to fail, a job starts exactly when the source's would.
  // With jobs told to fail, which skip, it decides as the source would had
  // they failed.
  it("starts each job exactly when the source's condition would", () => {
    const random = seeded(SEED);
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
    for (const id of ids) {
      const needs = needsOf(real[id] as Job);
      // Mostly passing, so conditions that need every result can hold.
      const passRate = needs.length > 4 ? 0.95 : 0.6;
      for (let trial = 0; trial < CASES; trial++) {
        const told = trial % 2 === 0 ? [] : [...needs, id].filter(() => random() < 0.15);
        const ref = pick(["refs/heads/main", "refs/heads/inf/a-change"]);
        const results = needs.map((need): [string, Result] => [
          need,
          need === "stop"
            ? "skipped"
            : random() < passRate
              ? "success"
              : pick(["failure", "skipped"]),
        ]);
        const outputs = Object.fromEntries(
          needs.map((need) => [
            need,
            Object.fromEntries(
              [...String(real[id]?.if ?? "").matchAll(/needs\.([\w-]+)\.outputs\.([\w-]+)/g)]
                .filter((m) => m[1] === need)
                .map((m) => [m[2], pick(values)]),
            ),
          ]),
        );
        // What the source reads: a told job failed. What the stand-in reads:
        // it skipped. Neither passed, and neither wrote an output.
        const reading = (asTold: Result) => ({
          needs: Object.fromEntries(
            results.map(([need, result]) => [
              need,
              told.includes(need)
                ? { result: asTold, outputs: {} }
                : { result, outputs: outputs[need] },
            ]),
          ),
        });
        const starts = (condition: string | undefined, contexts: ReturnType<typeof reading>) => {
          const all = Object.values(contexts.needs).map((need) => need.result);
          return jobStarts(condition ?? "true", contexts, {
            success: all.every((result) => result === "success"),
            failure: all.includes("failure"),
            always: true,
            cancelled: false,
          });
        };
        const expected =
          !told.includes(id) &&
          starts(real[id]?.if, {
            ...reading("failure"),
            github: { ref, run_attempt: "1" },
          } as never);
        const got = starts(stand[id]?.if, {
          ...reading("skipped"),
          inputs: { stand_in_fail: JSON.stringify(told), stand_in_ref: ref },
          // The caller's own ref, which no rewritten condition reads.
          github: { ref: "refs/pull/1/merge", run_attempt: "1" },
        } as never);
        expect(got, `${id} with ${JSON.stringify({ results, outputs, told, ref })}`).toBe(expected);
      }
    }
  }, 120_000);
});

describe("the stand-ins' steps", () => {
  // They run on every change that edits a job order, outside contributors'
  // included, so they take no action or secret, and no job's steps hold a permission.
  it("hold no action, secret, environment or permission", () => {
    const files = [
      ...STAND_INS.map(({ source }) => standIn(source, read(`.github/workflows/${source}`))),
      calledStandIn(),
    ];
    for (const file of files) {
      for (const job of Object.values(yaml.load(file).jobs) as Record<string, unknown>[]) {
        expect(job.permissions).toEqual(job.uses ? { contents: "read" } : {});
        expect(job.environment).toBeUndefined();
        expect(job.secrets).toBeUndefined();
        for (const step of (job.steps ?? []) as Record<string, unknown>[])
          expect(step.uses).toBeUndefined();
      }
      expect(file).not.toMatch(/\bsecrets\./);
    }
  });
});

it("refuses a condition that reads failure(), which a skipped job cannot stand for", () => {
  const source = [
    "on: { workflow_call: {} }",
    "jobs:",
    "  a: {}",
    "  b:",
    "    needs: a",
    "    if: ${{ failure() }}",
    "",
  ].join("\n");
  expect(() => standIn("x.yml", source)).toThrow(/failure\(\)/);
});

// What GitHub reported for the stand-in of the commit whose alphas published
// nothing, and of the workflow as it is mended.
describe("the comparison, on GitHub's own readings", () => {
  const { green, red } = JSON.parse(read("tests/fixtures/job-order/rolling-alpha.json"));
  const problems = (reading: typeof green) =>
    jobOrderProblems(reading.results, reading.mustRun.split(" "));

  it("passes the mended workflow", () => {
    expect(problems(green)).toEqual([]);
  });

  it("names each job the empty alphas skipped", () => {
    expect(problems(red)).toEqual([
      "verify was skipped, and it must run",
      "linux was skipped, and it must run",
      "windows was skipped, and it must run",
      "zip was skipped, and it must run",
      "update was skipped, and it must run",
      "signed-installer was skipped, and it must run",
      "upload was skipped, and it must run",
      "publish was skipped, and it must run",
      "live-catalog is listed, and the workflow has no such job",
    ]);
  });

  it("names a job that ran though its kind skips it", () => {
    expect(jobOrderProblems(green.results, green.mustRun.split(" ").slice(1))).toEqual([
      "resolve ran, and it must be skipped",
    ]);
  });
});
