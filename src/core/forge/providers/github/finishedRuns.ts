import type { WorkflowJob, WorkflowRun } from "../../workflows";

/** A job as its run's list gave it; a batched read names the steps of failed jobs only. */
export type ListedJob = Omit<WorkflowJob, "steps"> & { steps?: WorkflowJob["steps"] };

/** How long a finished run stands as read: a rerun made outside the app would go unseen for that long. */
const FINISHED_RUN_KNOWN_MS = 60 * 60_000;
/** The runs, jobs and steps kept together, at some 200 bytes each; past it the runs read longest ago go. */
export const FINISHED_RUNS_MAX_ITEMS = 100_000;

type Known = { run: WorkflowRun; at: number; jobs: Map<number, ListedJob>; items: number };

/**
 * Finished runs and their jobs as GitHub last gave them, so a job's log needs
 * only its download (docs/forge.md, "Reading many runs together"). A job is
 * held only under the run whose own list named it, and nothing here is
 * answered to another sign-in: `reader` names the sign-in and the project.
 */
export class FinishedRuns {
  private readonly known = new Map<string, Known>();
  private items = 0;

  constructor(private readonly options: { now?: () => number; maxItems?: number } = {}) {}

  /** A run just read: kept once finished; one going again, or in another attempt, drops what was known. */
  heard(reader: string, run: WorkflowRun): void {
    const key = keyOf(reader, run.id);
    const before = this.known.get(key);
    this.drop(key);
    if (run.status !== "completed") return;
    const same = before?.run.attempt === run.attempt && before.run.finishedAt === run.finishedAt;
    this.keep(key, run, this.now(), same ? before.jobs : new Map());
  }

  /** The whole job list of a run already heard; one that moved on between the two reads is not kept. */
  listed(reader: string, runId: number, jobs: readonly ListedJob[]): void {
    const key = keyOf(reader, runId);
    const known = this.known.get(key);
    if (!known) return;
    const its = jobs.every(
      (job) =>
        job.runId === runId && job.attempt === known.run.attempt && job.status === "completed",
    );
    if (!its) return;
    this.drop(key);
    this.keep(
      key,
      known.run,
      known.at,
      new Map(jobs.map((job) => [job.id, job.steps ? job : { ...job, ...stepsOf(known, job.id) }])),
    );
  }

  job(reader: string, runId: number, jobId: number) {
    const known = this.known.get(keyOf(reader, runId));
    const job = known?.jobs.get(jobId);
    if (!known || !job || this.now() - known.at > FINISHED_RUN_KNOWN_MS) return undefined;
    return { run: known.run, job };
  }

  jobs(reader: string, runId: number): ListedJob[] {
    return [...(this.known.get(keyOf(reader, runId))?.jobs.values() ?? [])];
  }

  /** Drops one run of the project, named by its number or by a job's in its list, for every sign-in. */
  forget(project: string, named: { runId: number } | { jobId: number }): void {
    for (const [key, { run, jobs }] of this.known) {
      const its = "runId" in named ? run.id === named.runId : jobs.has(named.jobId);
      if (its && key.endsWith(keyOf(`\n${project}`, run.id))) this.drop(key);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private keep(key: string, run: WorkflowRun, at: number, jobs: Map<number, ListedJob>): void {
    let items = 1;
    for (const job of jobs.values()) items += 1 + (job.steps?.length ?? 0);
    this.known.set(key, { run, at, jobs, items });
    this.items += items;
    for (const oldest of this.known.keys()) {
      if (this.items <= (this.options.maxItems ?? FINISHED_RUNS_MAX_ITEMS)) break;
      this.drop(oldest);
    }
  }

  private drop(key: string): void {
    this.items -= this.known.get(key)?.items ?? 0;
    this.known.delete(key);
  }
}

function keyOf(reader: string, runId: number): string {
  return `${reader}\n${runId}`;
}

function stepsOf(known: Known, jobId: number): Pick<ListedJob, "steps"> {
  const steps = known.jobs.get(jobId)?.steps;
  return steps ? { steps } : {};
}
