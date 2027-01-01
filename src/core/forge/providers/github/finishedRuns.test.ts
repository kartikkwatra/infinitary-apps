import { expect, it } from "vitest";
import type { WorkflowRun } from "../../workflows";
import { FinishedRuns, type ListedJob } from "./finishedRuns";

/**
 * INF-18531's approved plan, part read-together: a log costs its download
 * alone "when the run and job are already known from an earlier or batched
 * read". What is known ends with time, with a run going again, and with the
 * room for it.
 */
const READER = "github.com 583231 1\nhttps://github.com/acme/meter";
const run = (id: number, over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id,
  name: "ci",
  headSha: "1fe170f8670d1c5b8f4c2f0f1d4c9a6be2d50a11",
  branch: "main",
  attempt: 1,
  status: "completed",
  conclusion: "success",
  url: `https://github.com/acme/meter/actions/runs/${id}`,
  finishedAt: Date.parse("2026-12-25T21:19:22Z"),
  ...over,
});
const job = (runId: number, over: Partial<ListedJob> = {}): ListedJob => ({
  id: runId * 10,
  runId,
  headSha: run(runId).headSha,
  attempt: 1,
  name: "unit-tests",
  status: "completed",
  conclusion: "success",
  ...over,
});
function known(options: { now?: () => number; maxItems?: number } = {}) {
  const runs = new FinishedRuns(options);
  runs.heard(READER, run(51));
  runs.listed(READER, 51, [job(51)]);
  return runs;
}

it("knows a finished run's job for an hour after its run was read, however its list came later", () => {
  let now = 0;
  const runs = known({ now: () => now });
  now = 60 * 60_000;
  runs.listed(READER, 51, [job(51)]);
  expect(runs.job(READER, 51, 510)?.run.id).toBe(51);
  now += 1;
  expect(runs.job(READER, 51, 510)).toBeUndefined();
});

it.each<[string, (runs: FinishedRuns) => void]>([
  [
    "is going again",
    (runs) => runs.heard(READER, run(51, { status: "in_progress", conclusion: null })),
  ],
  ["is in another attempt", (runs) => runs.heard(READER, run(51, { attempt: 2 }))],
  [
    "was named by a write",
    (runs) => {
      runs.forget("https://github.com/acme/meter", { runId: 5 });
      runs.forget("https://github.com/acme/other", { runId: 51 });
      expect(runs.job(READER, 51, 510)).toBeDefined();
      runs.forget("https://github.com/acme/meter", { runId: 51 });
    },
  ],
])("forgets a run's jobs once it %s", (_, change) => {
  const runs = known();
  expect(runs.job(READER, 51, 510)).toBeDefined();
  change(runs);
  expect(runs.job(READER, 51, 510)).toBeUndefined();
});

it.each<[string, ListedJob]>([
  ["of another run", job(52)],
  ["of another attempt", job(51, { attempt: 2 })],
  ["still going", job(51, { status: "in_progress", conclusion: null })],
])("keeps no list that names a job %s", (_, other) => {
  const runs = new FinishedRuns();
  runs.heard(READER, run(51));
  runs.listed(READER, 51, [job(51), other]);
  expect(runs.jobs(READER, 51)).toEqual([]);
});

it("forgets the run read longest ago past its room, counting runs, jobs and steps", () => {
  const step = { name: "Set up job", status: "completed", conclusion: "success", number: 1 };
  // Each run with its job and two steps is four items.
  const runs = new FinishedRuns({ maxItems: 8 });
  for (const id of [51, 52, 53]) {
    runs.heard(READER, run(id));
    runs.listed(READER, id, [job(id, { steps: [step, step] })]);
  }
  expect([51, 52, 53].map((id) => runs.job(READER, id, id * 10)?.run.id)).toEqual([
    undefined,
    52,
    53,
  ]);
});
