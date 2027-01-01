import type { TaskDelivery } from "../storage/taskRecordTypes";

/** How many of its own runs a task keeps: five watches at once, and a version's failed checks. */
const OWN_RUNS_KEPT = 30;

/** The task's own runs with these made the newest. */
export function ownRunsWith(delivery: TaskDelivery | null | undefined, runs: number[]): number[] {
  const kept = (delivery?.ownRuns ?? []).filter((run) => !runs.includes(run));
  return [...kept, ...new Set(runs)].slice(-OWN_RUNS_KEPT);
}

/**
 * Whether a run is the task's own to wait for: one it watches or watched, or
 * one a failed check of its change ran in. The watch ends as its run does,
 * and only then does the wake ask the task to read the failed log.
 */
export const isOwnRun = (delivery: TaskDelivery | null | undefined, run: number): boolean =>
  delivery?.ownRuns?.includes(run) === true ||
  delivery?.runWatches?.some((watch) => watch.runId === run) === true;
