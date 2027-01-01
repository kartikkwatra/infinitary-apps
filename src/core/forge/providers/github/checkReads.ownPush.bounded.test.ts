import { describe, expect, it } from "vitest";
import { checkSnapshotSummary } from "../../../../shared/checkSnapshot";
import { GitHubChecks } from "./checkReads";

// Bounded check of which workflow runs hold a pull request (#449, #1122;
// INF-1891 for the runs left out). The rule, written from the task's goal
// before the code: a run counts when a pull request event started it for this
// pull request, or a push to the pull request's own head branch in its own
// head repository did; a run started by hand, on a schedule or by another
// branch's push never counts. A push run GitHub says a newer run replaced is
// decided by the pull request's own newer run of the same workflow, where
// there is one that is unfinished or made a check of its own. A run cancelled
// before any job adds nothing (docs/forge.md). The pull request reads green only
// when every other run that counts passed, and never when none does.

const HEAD = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const REPO = "octo/meter";
const FORK = "someone/meter";
const NUMBER = 12;
const HOUR = 3_600_000;
/** GitHub's own words on a check its concurrency group cancelled, and on one a person cancelled. */
const REPLACED = [
  "Canceling since a higher priority waiting request for ci-CI-fix/meter exists",
  "The operation was canceled.",
];
const STOPPED = ["The run was canceled by @octocat.", "The operation was canceled."];

const EVENTS = [
  "push",
  "pull_request",
  "pull_request_target",
  "workflow_dispatch",
  "schedule",
] as const;
type Event = (typeof EVENTS)[number];
const STATES = [
  "passed",
  "failed",
  "running",
  "queued without a job",
  "replaced",
  "stopped",
  "cancelled before a job",
] as const;
type State = (typeof STATES)[number];
/** Whose branch the run names: the pull request's own, another one, or this repository's of the same name. */
type Home = "own" | "other branch" | "same name here" | "no repository named";
type Run = { event: Event; state: State; home: Home; workflow: number };
type Pull = { branch: string; source: string };

const ORDINARY: Pull = { branch: "fix/meter", source: REPO };
const FORKED: Pull = { branch: "fix/meter", source: FORK };
const BATCH: Pull = { branch: "infinitary-batch/main-7", source: REPO };

const forRequest = (event: Event) => event === "pull_request" || event === "pull_request_target";

function counts(run: Run, pull: Pull): boolean {
  if (run.event === "workflow_dispatch" || run.event === "schedule") return false;
  if (run.home === "own") return true;
  // GitHub lists only this repository's pushes here, so one naming no repository is never a fork's.
  return run.home === "no repository named" && pull.source === REPO;
}

/** What the rule says of two runs, `newer` naming which of them started last. */
function expected(runs: [Run, Run], newer: 0 | 1, pull: Pull): "green" | "red" | "pending" {
  const holding = runs.filter((run, at) => {
    if (!counts(run, pull) || run.state === "cancelled before a job") return false;
    const last = runs[newer];
    const decided =
      run.event === "push" &&
      run.state === "replaced" &&
      at !== newer &&
      forRequest(last.event) &&
      counts(last, pull) &&
      last.state !== "cancelled before a job" &&
      last.workflow === run.workflow;
    return !decided;
  });
  if (holding.some(({ state }) => ["failed", "replaced", "stopped"].includes(state))) return "red";
  return holding.length > 0 && holding.every(({ state }) => state === "passed")
    ? "green"
    : "pending";
}

const STATUS: Record<State, { status: string; conclusion: string | null }> = {
  passed: { status: "completed", conclusion: "success" },
  failed: { status: "completed", conclusion: "failure" },
  running: { status: "in_progress", conclusion: null },
  "queued without a job": { status: "queued", conclusion: null },
  replaced: { status: "completed", conclusion: "cancelled" },
  stopped: { status: "completed", conclusion: "cancelled" },
  "cancelled before a job": { status: "completed", conclusion: "cancelled" },
};

type Listed = { workflowRuns: object[]; checkRuns: object[]; notes: Record<number, string[]> };

/** Reads the pull request from GitHub's lists, as one overall state. */
async function overall({ workflowRuns, checkRuns, notes }: Listed, pull: Pull) {
  const checks = new GitHubChecks({
    place: "GitHub",
    repoPath: `/repos/${REPO}`,
    source: pull.source,
    read: async () => ({ total_count: workflowRuns.length, workflow_runs: workflowRuns }),
    pages: async <T>(path: string, itemsOf: (page: unknown) => T[]) => {
      const annotated = /\/check-runs\/(\d+)\/annotations$/.exec(path)?.[1];
      return {
        items: annotated
          ? itemsOf((notes[Number(annotated)] ?? []).map((message) => ({ message })))
          : itemsOf(path.endsWith("/check-runs") ? { check_runs: checkRuns } : { statuses: [] }),
        complete: true,
      };
    },
  });
  const facts = await checks.read({
    url: null,
    branch: pull.branch,
    headSha: HEAD,
    number: NUMBER,
  });
  return checkSnapshotSummary({ headSha: HEAD, ...facts, absenceDeclared: false }).overall;
}

/** GitHub's lists for two runs; the first re-run after the second keeps its lower number. */
function listed(runs: [Run, Run], newer: 0 | 1, pull: Pull): Listed {
  const now = Date.now();
  const notes: Record<number, string[]> = {};
  const workflowRuns = runs.map((run, at) => ({
    id: 100 + at,
    name: `ci ${run.workflow}`,
    workflow_id: run.workflow,
    check_suite_id: 1000 + at,
    event: run.event,
    run_number: 98 + at,
    run_attempt: newer === 0 && at === 0 ? 2 : 1,
    ...STATUS[run.state],
    run_started_at: new Date(now - (at === newer ? HOUR : 2 * HOUR)).toISOString(),
    head_branch: run.home === "other branch" ? "fix/alias" : pull.branch,
    ...(run.home === "no repository named"
      ? {}
      : { head_repository: { full_name: run.home === "same name here" ? REPO : pull.source } }),
    pull_requests: forRequest(run.event) && run.home === "own" ? [{ number: NUMBER }] : [],
  }));
  const checkRuns = runs.flatMap((run, at) => {
    if (run.state === "queued without a job" || run.state === "cancelled before a job") return [];
    notes[9000 + at] = run.state === "replaced" ? REPLACED : run.state === "stopped" ? STOPPED : [];
    return [
      {
        id: 9000 + at,
        name: "build",
        ...STATUS[run.state],
        completed_at: run.state === "running" ? null : new Date(now - HOUR).toISOString(),
        check_suite: { id: 1000 + at },
        app: { slug: "github-actions" },
      },
    ];
  });
  return { workflowRuns, checkRuns, notes };
}

function everyRun(pull: Pull): Omit<Run, "workflow">[] {
  return EVENTS.flatMap((event) => {
    const homes: Home[] = ["own", "other branch"];
    if (event === "push") homes.push("no repository named");
    if (pull.source !== REPO) homes.push("same name here");
    return homes.flatMap((home) => STATES.map((state) => ({ event, state, home })));
  });
}

describe("which runs hold a pull request (bounded)", () => {
  it.each([
    ["a pull request of this repository", ORDINARY, 21_266],
    ["a fork's pull request", FORKED, 45_080],
    ["a batch's pull request", BATCH, 21_266],
  ])("every pair of runs on %s", async (_, pull, pairs) => {
    const wrong: string[] = [];
    let cases = 0;
    for (const first of everyRun(pull))
      for (const second of everyRun(pull))
        for (const workflow of [7, 8])
          for (const newer of [0, 1] as const) {
            // Two runs of one workflow and event: checkReads.bounded.test.ts owns which decides.
            if (workflow === 7 && first.event === second.event) continue;
            const runs: [Run, Run] = [
              { ...first, workflow: 7 },
              { ...second, workflow },
            ];
            const read = await overall(listed(runs, newer, pull), pull);
            const rule = expected(runs, newer, pull);
            if (read !== rule)
              wrong.push(`${JSON.stringify(runs)} newer ${newer}: rule ${rule}, read ${read}`);
            cases++;
          }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(cases).toBe(pairs);
  });

  // The runs, checks and notes GitHub gave on Dec 29, 2026 for a public pull
  // request whose workflow runs on push and pull_request in one concurrency
  // group, its names replaced.
  it("reads a push run its pull request's run replaced by that run's checks alone", async () => {
    const run = {
      name: "CI Build",
      workflow_id: 214571184,
      status: "completed",
      head_branch: ORDINARY.branch,
      head_repository: { full_name: REPO },
      pull_requests: [{ number: NUMBER }],
    };
    const push = {
      ...run,
      id: 50079455144,
      event: "push",
      run_number: 98,
      check_suite_id: 135352810106,
      conclusion: "cancelled",
      run_started_at: "2026-12-17T14:45:10Z",
      updated_at: "2026-12-17T14:45:21Z",
    };
    const request = {
      ...run,
      id: 50079471859,
      event: "pull_request",
      run_number: 99,
      check_suite_id: 135352853507,
      conclusion: "success",
      run_started_at: "2026-12-17T14:45:14Z",
      updated_at: "2026-12-17T14:52:29Z",
    };
    const check = (id: number, name: string, suite: number, conclusion: string, ended: string) => ({
      id,
      name,
      status: "completed",
      conclusion,
      completed_at: ended,
      check_suite: { id: suite },
      app: { slug: "github-actions" },
    });
    const replaced = [
      check(154395914031, "build / build", 135352810106, "cancelled", "2026-12-17T14:45:21Z"),
      check(154395913017, "integrity-guard", 135352810106, "cancelled", "2026-12-17T14:45:14Z"),
    ];
    const answers = (build: string): Listed => ({
      workflowRuns: [request, push],
      checkRuns: [
        check(154396062010, "build / build", 135352853507, build, "2026-12-17T14:52:29Z"),
        check(154396061645, "integrity-guard", 135352853507, "success", "2026-12-17T14:46:17Z"),
        ...replaced,
      ],
      notes: { 154395914031: REPLACED, 154395913017: REPLACED },
    });
    expect(await overall(answers("success"), ORDINARY)).toBe("green");
    expect(await overall(answers("failure"), ORDINARY)).toBe("red");
  });
});
