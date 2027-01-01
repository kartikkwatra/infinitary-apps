import type { BatchChange } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import type { ForgeCheck, ForgeCheckState, ForgeJob } from "../forge";
import { WORKFLOWS_WAIT_MS } from "../forge/awaitedWorkflows";

// Intent: INF-23517's approved plan, "the first batch under a new name holds for each job the
// last batch ran and it did not, and a batch under the same name never does", on hosts whose
// checks name no workflow, after "the same ten minutes" and "in the same panel and words".
//
// The project and its host are `batchesHarness.ts`; the host names its jobs as GitLab's does,
// beside checks whose own names carry the kind of pipeline.

const HEADS = [
  "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736",
];
const [FIRST, SECOND, THIRD] = HEADS.map(
  (head, index): BatchChange => ({
    taskId: `t-${index}`,
    branch: `fm/task-${index}`,
    head,
    title: ["fix: read dates", "feat: export as CSV", "fix: keep the legend"][index] as string,
    body: "- One thing a person sees.",
    at: 1_000 * (index + 1),
  }),
) as [BatchChange, BatchChange, BatchChange];

const STATES = {
  ran: "success",
  failed: "failure",
  skipped: "skipped",
  running: "pending",
} as const satisfies Record<string, ForgeCheckState>;
type Did = keyof typeof STATES | "absent";
const NAMES = ["deploy", "unit"] as const;
type Pair = readonly [deploy: Did, unit: Did];
type Reading = [checks: ForgeCheck[], jobs?: ForgeJob[]];

/** A batch's jobs: `lint`, which always passes, and the two that did `pair`. */
function reading(pair: Pair, kind = "branch"): Reading {
  const jobs: ForgeJob[] = [
    { name: "lint", state: "success" },
    ...NAMES.flatMap((name, at) => {
      const did = pair[at] as Did;
      return did === "absent" ? [] : [{ name, state: STATES[did] }];
    }),
  ];
  return [jobs.map(({ name, state }) => ({ name: `${name} [${kind}]`, state })), jobs];
}

/** The first batch merged under the app's own name after `last`, and the second open under `name`. */
async function secondBatch(name: string, last: Reading) {
  const home = setup();
  home.approve(FIRST);
  await home.pass();
  home.host.report(...last);
  home.host.ready("clean");
  await home.pass();
  expect(home.host.merges).toHaveLength(1);
  home.repos.recordBatchNames(REPO, { inUse: name });
  home.approve(SECOND);
  await home.pass();
  home.host.ready("clean");
  return home;
}

const pairs = (did: readonly Did[]): Pair[] =>
  did.flatMap((deploy) => did.map((unit) => [deploy, unit] as const));
const BEFORE = pairs(["ran", "skipped", "absent"]);
const NOW = pairs(["ran", "failed", "skipped", "running", "absent"]);

describe("a batch whose host names its jobs (bounded check)", () => {
  // Every pair of what two jobs did in the last batch and in this one, read just before the
  // wait after its push ends and just after it, on the real Batches over its stand-in host.
  for (const [name, title] of [
    [
      "acme/batch-",
      "the first under another name holds for each job the last one ran and it did not",
    ],
    [
      "infinitary-batch/",
      "one under the same name never holds or waits for a job that did not run",
    ],
  ] as const)
    it(title, async () => {
      let cases = 0;
      for (const last of BEFORE)
        for (const now of NOW) {
          const home = await secondBatch(name, reading(last));
          home.host.report(...reading(now, "merge request"));
          const failing = NAMES.filter((_, at) => now[at] === "failed");
          const runs = now.includes("running");
          const lost = (did: Did) =>
            name === "infinitary-batch/"
              ? []
              : NAMES.filter((_, at) => last[at] === "ran" && now[at] === did);
          let merged = false;
          for (const [elapsed, early] of [
            [WORKFLOWS_WAIT_MS - 1_000, true],
            [1_000, false],
          ] as const) {
            cases++;
            home.advance(elapsed);
            await home.pass();
            const order = `${last.join(", ")} before; ${now.join(", ")} now; early ${early}`;
            const waited = early || runs ? lost("absent") : [];
            const absent = early || runs ? [] : lost("absent");
            const skipped = lost("skipped");
            const held = [
              ...failing.map((job) => `${job} [merge request]`),
              ...skipped.map((job) => `${job} (skipped)`),
              ...absent.map((job) => `${job} (not started)`),
            ];
            const suspected = [...(failing.length ? [] : skipped), ...absent];
            merged ||= !held.length && !waited.length && !runs;
            const hold = home.record().open?.hold;
            expect([...(hold?.checks ?? [])].sort(), order).toEqual(held.sort());
            expect([...(hold?.notStarted?.checks ?? [])].sort(), order).toEqual(suspected.sort());
            expect(home.host.merges, order).toHaveLength(merged ? 2 : 1);
          }
        }
      expect(cases).toBe(450);
    }, 60_000);
});

describe("the first batch under another name that lost a job", () => {
  const BOTH = reading(["ran", "ran"]);
  const LOST = reading(["absent", "ran"]);

  async function held() {
    const home = await secondBatch("acme/batch-", BOTH);
    home.host.report(...LOST);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    return home;
  }

  it("names the job, its branch and the earlier name, and merges once the job ran", async () => {
    const home = await held();
    const { hold, branch } = home.open();
    expect(hold).toMatchObject({
      reason: "checks",
      checks: ["deploy (not started)"],
      notStarted: { checks: ["deploy"], branch, before: "infinitary-batch/" },
    });
    home.host.report(...BOTH);
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("merges once answered as passed, and a batch under a later name no longer expects the job", async () => {
    const home = await held();
    expect(await home.batches.declarePassed(REPO, home.open().head)).toBeUndefined();
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
    expect(home.record()).toMatchObject({ jobs: ["lint", "unit"], workflowsOn: "acme/batch-" });

    home.repos.recordBatchNames(REPO, { inUse: "release-train/" });
    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(...LOST);
    await home.pass();
    expect(home.host.merges).toHaveLength(3);
  });

  it("expects nothing of the next batch once a version that ran no job at all is answered as passed", async () => {
    const home = await secondBatch("acme/batch-", BOTH);
    home.host.report([], []);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.open().hold?.notStarted?.checks).toEqual(["deploy", "lint", "unit"]);
    expect(await home.batches.declarePassed(REPO, home.open().head)).toBeUndefined();
    await home.pass();
    expect(home.record().jobs).toBeUndefined();
    expect(home.record().workflowsOn).toBe("acme/batch-");
  });

  it("merges where the host names no jobs, as a Bitbucket Data Center server's build statuses do not", async () => {
    const home = await secondBatch("acme/batch-", [[passed("build infinitary-batch/3f9c21d7")]]);
    home.host.report([passed("build acme/batch-1a2b3c4d")]);
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });
});
