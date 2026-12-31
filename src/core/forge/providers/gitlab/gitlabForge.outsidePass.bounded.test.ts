import { checkSnapshotSummary, noCheckRan } from "@shared/checkSnapshot";
import { describe, expect, it } from "vitest";
import { GitLabForge } from "./gitlabForge";

// Bounded check of what an outside service's pass may stand for on GitLab (outside issue
// #3169). The rules, written from that report before the code:
// 1. Where the project's own pipeline ran for another version of the change, or GitLab skipped
//    it at this one, a version none has run on reads as one no check ran on, however many
//    outside services passed there.
// 2. A pipeline GitLab made for an outside status never sets aside the project's own on its ref;
//    the project's later one still sets aside every earlier one there.
// 3. A project whose checks all run outside GitLab passes, fails and waits on them, and a
//    pipeline made only of trigger jobs, which GitLab's jobs list leaves out, counts as one.
// The answers are the shapes GitLab gives: a `[skip ci]` pipeline has no job, and an outside
// status posted later joins it, so it then reads passed with still no job.

const HEAD = "4f1c2a9be07d3586c1f0a7d2e94b6358ad71c0e2";
const EARLIER = "b03e6d71c25fa8894d0e1b7c6a3f52d980c4e7a1";
const BRANCH = "fix-tide-table";
const HOST = "gitlab.example.com";
const PROJECT = `/api/v4/projects/${encodeURIComponent("harbor/tides")}`;

const SHAPES = {
  "own passed": { source: "push", status: "success", jobs: 1, bridges: 0 },
  "own failed": { source: "push", status: "failed", jobs: 1, bridges: 0 },
  "own unreadable config": { source: "push", status: "failed", jobs: 0, bridges: 0 },
  "own running": { source: "push", status: "running", jobs: 1, bridges: 0 },
  "own triggers passed": { source: "push", status: "success", jobs: 0, bridges: 1 },
  "own [skip ci]": { source: "push", status: "skipped", jobs: 0, bridges: 0 },
  "own [skip ci] with an outside pass": { source: "push", status: "success", jobs: 0, bridges: 0 },
  "outside passed": { source: "external", status: "success", jobs: 0, bridges: 0 },
  "outside failed": { source: "external", status: "failed", jobs: 0, bridges: 0 },
  "outside running": { source: "external", status: "running", jobs: 0, bridges: 0 },
} as const;
type Shape = keyof typeof SHAPES;
type OnHead = { shape: Shape; ref: "branch" | "request" };

const NAMES = Object.keys(SHAPES) as Shape[];
/** What ran for the change's version before, and whether that shows the project runs its own. */
const BEFORE: [Shape | "nothing", boolean][] = [
  ["nothing", false],
  ["outside passed", false],
  ["own [skip ci]", false],
  ["own [skip ci] with an outside pass", false],
  ["own passed", true],
  ["own unreadable config", true],
  ["own triggers passed", true],
];

const isOwn = (shape: Shape) => shape.startsWith("own");
const isSkip = (shape: Shape) => shape.startsWith("own [skip ci]");

/** What the rules above read from the pipelines at the version, listed oldest first. */
function ruled(onHead: OnHead[], runsOwn: boolean): "green" | "red" | "pending" {
  const standing = onHead.filter(
    ({ shape, ref }, index) =>
      !onHead
        .slice(index + 1)
        .some((later) => later.ref === ref && (isOwn(later.shape) || !isOwn(shape))),
  );
  const shapes = standing.map(({ shape }) => shape);
  const states = shapes.map((shape) => SHAPES[shape].status);
  if (states.includes("failed")) return "red";
  if (states.includes("running")) return "pending";
  if (shapes.some((shape) => isOwn(shape) && !isSkip(shape))) return "green";
  return shapes.includes("outside passed") && !runsOwn && !shapes.some(isSkip)
    ? "green"
    : "pending";
}

function reading(onHead: OnHead[], before: Shape | "nothing", request: boolean) {
  const listed = [
    ...(before === "nothing" ? [] : [{ ...SHAPES[before], sha: EARLIER, ref: BRANCH }]),
    ...onHead.map(({ shape, ref }) => ({
      ...SHAPES[shape],
      sha: HEAD,
      ref: ref === "branch" ? BRANCH : "refs/merge-requests/7/head",
    })),
  ].map((pipeline, index) => ({ ...pipeline, id: 401 + index }));
  const forge = new GitLabForge(
    { kind: "gitlab", host: HOST, owner: "harbor", name: "tides", dir: "/r" },
    {
      token: async () => "glpat-made-up",
      apiBaseUrl: `https://${HOST}/api/v4`,
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(String(input));
        const path = pathname.slice(PROJECT.length);
        if (path === "/merge_requests/7/pipelines") return Response.json(listed);
        if (path === "/pipelines")
          return Response.json(
            listed.filter(
              ({ sha, ref }) =>
                sha === (searchParams.get("sha") ?? sha) &&
                ref === (searchParams.get("ref") ?? ref),
            ),
          );
        const [, id, list] = /^\/pipelines\/(\d+)\/(jobs|bridges)$/.exec(path) ?? [];
        const pipeline = listed.find((one) => one.id === Number(id));
        if (!pipeline || !list) throw new Error(`GitLab was asked for ${path}`);
        const { status } = pipeline;
        return Response.json(
          Array.from({ length: pipeline[list as "jobs" | "bridges"] }, () => ({
            id: pipeline.id * 10,
            name: "test",
            status,
          })),
        );
      },
    },
  );
  return forge.checks({
    ...(request ? { number: 7 } : {}),
    branch: BRANCH,
    headSha: HEAD,
    url: null,
  });
}

const lists = (length: number, refs: OnHead["ref"][]): OnHead[][] =>
  length === 0
    ? [[]]
    : lists(length - 1, refs).flatMap((rest) =>
        NAMES.flatMap((shape) => refs.map((ref) => [...rest, { shape, ref }])),
      );

async function expectRuled(cases: OnHead[][], request: boolean) {
  const wrong: string[] = [];
  for (const [before, runsOwn] of BEFORE)
    for (const onHead of cases) {
      const checks = await reading(onHead, before, request);
      const { overall } = checkSnapshotSummary({
        headSha: HEAD,
        items: checks.items,
        complete: checks.complete,
        absenceDeclared: false,
      });
      const expected = ruled(onHead, runsOwn);
      if (overall !== expected)
        wrong.push(`${JSON.stringify({ before, onHead })}: ${overall}, not ${expected}`);
    }
  expect(wrong).toEqual([]);
}

describe("an outside service's pass on GitLab", () => {
  it("stands for the checks of a merge request only where the project runs none of its own", async () => {
    const both: OnHead["ref"][] = ["branch", "request"];
    await expectRuled(
      [0, 1, 2].flatMap((length) => lists(length, both)),
      true,
    );
  });

  it("follows the same rule with three pipelines on one ref", async () => {
    await expectRuled(lists(3, ["branch"]), true);
  });

  it("follows the same rule on a pushed branch with no merge request", async () => {
    await expectRuled(
      [0, 1, 2].flatMap((length) => lists(length, ["branch"])),
      false,
    );
  });

  it("is named with where it came from, left out or counted", async () => {
    const onHead: OnHead[] = [{ shape: "outside passed", ref: "branch" }];
    const leftOut = await reading(onHead, "own passed", true);
    expect(leftOut.outsideOnly).toEqual(["pipeline #402 (branch, from an outside service)"]);
    expect(noCheckRan(leftOut.items)).toBe(true);
    const counted = await reading(onHead, "outside passed", true);
    expect(counted.outsideOnly).toBeUndefined();
    expect(counted.items.map(({ name, state }) => `${name}: ${state}`)).toEqual([
      "pipeline #402 (branch, from an outside service): success",
    ]);
  });
});
