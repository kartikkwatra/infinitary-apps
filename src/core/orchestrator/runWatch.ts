import type { CheckRepairLedger } from "@shared/checkRepair";
import { said } from "@shared/i18n/said";
import type { RunChecks } from "@shared/tasks";
import {
  allowanceResetOf,
  ForgeError,
  hostWaitAfter,
  type WorkflowJobLine,
  type WorkflowJobList,
  type WorkflowRun,
} from "../forge";
import type { InboxStore } from "../storage/inboxStore";
import type { RunWatch, RunWatchReading, TaskDelivery } from "../storage/taskRecords";
import type { ChangeEvidenceUpdate } from "../tasks/taskDeliveries";
import { TaskService } from "../tasks/taskService";
import { observeRunFailures } from "./checkRepair";
import type { RunBatchFacts } from "./deliveryWakes";
import type { ReadingTurns } from "./readingTurns";
import type { TypedWake } from "./wakes";
import { queueAfter, watchTimedOut } from "./watchQueue";

/**
 * How long a run watch reads one run before it wakes the crewmate that the
 * run is still going, not counting time the run waits in its CI's queue
 * while another run of the project runs; every watch ends by
 * `WATCH_LIMIT_MS` (`./watchQueue.ts`).
 */
export const RUN_WATCH_BOUND_MS = 3 * 60 * 60_000;
export const RUN_WATCH_LIMIT = 5;
export const RUN_WATCH_TICK_MS = 60_000;

export type RunReading = { run: WorkflowRun; list: WorkflowJobList };

export function runFinished(run: WorkflowRun): boolean {
  return run.status === "completed" || run.conclusion !== null;
}

/** Hosts normalize terminal job conclusions; GitLab exposes allowed failures explicitly. */
export function failedRunJobs(list: WorkflowJobList): WorkflowJobLine[] {
  return list.jobs.filter(
    (job) =>
      !job.allowedToFail &&
      ["failure", "failed", "timed_out", "startup_failure", "action_required"].includes(
        job.conclusion ?? "",
      ),
  );
}

/** A run's state for the checks cell: running until it ends, then by its conclusion. */
function runChecksState(run: WorkflowRun): RunChecks["state"] {
  if (!runFinished(run)) return "running";
  const conclusion = run.conclusion ?? run.status;
  if (conclusion === "success" || conclusion === "skipped") return "passed";
  if (conclusion === "cancelled" || conclusion === "canceled") return "cancelled";
  return "failed";
}

/** Job states on both hosts that mean a machine has taken the job. */
const STARTED_JOB_STATES = new Set(["in_progress", "running"]);

/**
 * Job states that wait for a machine: GitHub's `queued` and `pending`,
 * GitLab's `created`, `pending` and `waiting_for_resource`, Bitbucket's
 * `pending` and `ready`. A job waiting for a person, such as GitHub's
 * `waiting` for an environment's approval or GitLab's `manual`, is not one.
 */
const QUEUED_JOB_STATES = new Set([
  "queued",
  "pending",
  "created",
  "waiting_for_resource",
  "ready",
]);

/**
 * Every unfinished job of the run waits for a machine, so the watch leaves
 * the wait out; a job waiting for a person keeps the wait counted.
 */
function jobsQueued(jobs: readonly { status: string; conclusion: string | null }[]): boolean {
  return jobs.every((job) => job.conclusion !== null || QUEUED_JOB_STATES.has(job.status));
}

/**
 * What a read of an unfinished run shows on the merge card's strip: its
 * version and page, and whether a machine runs any of its jobs now or every
 * unfinished job still waits for one - a run whose first jobs finished
 * while the rest wait reads as queued. The state keeps the time the app's
 * reads first saw it, so a long wait shows how long. None once the run
 * finished.
 */
export function watchReadingOf(
  watch: RunWatch | undefined,
  { run, list }: RunReading,
  now: number,
): RunWatchReading | undefined {
  if (runFinished(run)) return undefined;
  const state = list.jobs.some((job) => STARTED_JOB_STATES.has(job.status)) ? "running" : "queued";
  const kept = watch?.reading;
  const since = kept && kept.state === state && kept.head === run.headSha ? kept.since : now;
  return { head: run.headSha, url: run.url, state, since, at: now };
}

/**
 * A watched run's reading for the checks cell (INF-594): the same run's
 * newer reading replaces the one shown, and so does a run the host started
 * at or after it; an older run leaves the newer one shown, and gives none.
 */
export function runChecksOf(
  delivery: TaskDelivery | null | undefined,
  run: WorkflowRun,
  at: number,
): RunChecks | undefined {
  const shown = delivery?.runChecks;
  if (
    shown &&
    shown.runId !== run.id &&
    (run.startedAt === undefined || (shown.startedAt ?? 0) > run.startedAt)
  )
    return undefined;
  return {
    runId: run.id,
    name: run.name,
    state: runChecksState(run),
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
    at,
  };
}

/** Keeps a watched run's reading on the task for the checks cell (`runChecksOf`). */
export function recordRunChecks(
  tasks: Pick<TaskService, "get"> & {
    delivery: Pick<TaskService["delivery"], "recordChangeEvidence">;
  },
  taskId: string,
  run: WorkflowRun,
  at: number,
): void {
  const runChecks = runChecksOf(tasks.get(taskId)?.delivery, run, at);
  if (runChecks) tasks.delivery.recordChangeEvidence(taskId, { runChecks });
}

/**
 * Keeps a run's failed jobs on the task's repair ledger (INF-688): a job a
 * reading names failed is an observed failing head/check at the run's
 * version, so its diagnosis and rerun reservation need no pull request.
 */
export function recordRunFailures(
  tasks: Pick<TaskService, "get"> & {
    delivery: Pick<TaskService["delivery"], "recordChangeEvidence">;
  },
  taskId: string,
  reading: RunReading,
): void {
  const ledger = runFailuresOf(tasks.get(taskId)?.delivery, reading);
  if (ledger) tasks.delivery.recordChangeEvidence(taskId, { ciRepair: ledger });
}

/** The repair ledger with a reading's failed jobs on it, or none when it already holds them. */
function runFailuresOf(
  delivery: TaskDelivery | null | undefined,
  { run, list }: RunReading,
): CheckRepairLedger | undefined {
  return observeRunFailures(delivery, run, {
    failed: failedRunJobs(list).map((job) => job.name),
    complete: list.complete,
  });
}

export function runWatchOnce(watch: RunWatch, event: "failure" | "end"): string {
  return `run-watch:${watch.runId}:${watch.since}:${event}`;
}

/** One watch of a task: a later watch of the same run starts its own waits. */
function waitKey(taskId: string, watch: RunWatch): string {
  return `${taskId}:${watch.runId}:${watch.since}`;
}

/** Saved task facts, plain forge reads on the supervisor's tick, and durable named steers. */
export class RunWatcher {
  private readonly reading = new Set<string>();
  /**
   * Each watch's last wait after the host refused its read for its rate
   * limit, by `waitKey`: the next refusal doubles it (`hostWaitAfter`), and
   * a read that answers forgets it. Held while the app runs; a restart
   * starts again at a minute, and the saved `nextAt` still keeps the time
   * the host named.
   */
  private readonly waits = new Map<string, number>();

  constructor(
    private readonly host: {
      tasks: TaskService;
      inbox: Pick<InboxStore, "woken">;
      read(taskId: string, runId: number): Promise<RunReading>;
      steer(taskId: string, wake: TypedWake): Promise<unknown>;
      /**
       * The batch of the captain's approved changes a run checks, when the
       * task is not one of its changes (INF-4574): absent where no batch is read.
       */
      batchOf?: (taskId: string, run: WorkflowRun) => RunBatchFacts | undefined;
      /**
       * Whether another run of the task's project runs now, not this one
       * (`CheckWatcherHost.othersRunning`): asked only while the watched run
       * waits in its CI's queue. Absent = never.
       */
      othersRunning?: (
        taskId: string,
        own: { head?: string; run?: number },
        now: number,
      ) => Promise<boolean>;
      /**
       * The line the minute's readings take (`ChangeChecks.turns`): each wait
       * of a reading ends in that reading's own event-loop turn. Absent = a
       * reading goes on as soon as its answer lands.
       */
      turns?: Pick<ReadingTurns, "after">;
    },
  ) {}

  async poll(now: number): Promise<void> {
    const live = this.host.tasks.listLive();
    const standing = new Set(
      live.flatMap((task) =>
        (task.delivery?.runWatches ?? []).map((watch) => waitKey(task.id, watch)),
      ),
    );
    for (const key of this.waits.keys()) if (!standing.has(key)) this.waits.delete(key);
    await Promise.all(
      live.flatMap((task) =>
        (task.delivery?.runWatches ?? [])
          .filter((watch) => watch.nextAt <= now)
          .map((watch) =>
            this.pollRun(task.id, watch, now).catch((caught: unknown) => {
              console.warn("[crew] run watch could not read a task:", caught);
            }),
          ),
      ),
    );
  }

  private async pollRun(taskId: string, watch: RunWatch, now: number): Promise<void> {
    const key = `${taskId}:${watch.runId}`;
    if (this.reading.has(key)) return;
    this.reading.add(key);
    const reader = {};
    const inTurn = <T>(answer: Promise<T>): Promise<T> =>
      this.host.turns?.after(reader, answer) ?? answer;
    try {
      if (!this.current(taskId, watch)) return;
      if (this.host.inbox.woken(taskId, runWatchOnce(watch, "end"))) {
        this.clear(taskId, watch);
        return;
      }
      let read: RunReading;
      try {
        read = await inTurn(this.host.read(taskId, watch.runId));
      } catch (caught) {
        if (!this.current(taskId, watch)) return;
        // The host's rate limit is a wait, not a verdict (INF-2149): no read
        // before the time it named, and a minute or more, doubling while it
        // keeps refusing, as GitHub's rate-limit page asks.
        const resetAt = allowanceResetOf(caught);
        const transient =
          !(caught instanceof ForgeError) ||
          caught.failure === "transient" ||
          resetAt !== undefined;
        const inBound = !watchTimedOut({
          since: watch.since,
          now,
          boundMs: RUN_WATCH_BOUND_MS,
          queue: watch.queue,
          waiting: false,
          held: false,
        });
        if (transient && inBound) {
          const wait =
            resetAt === undefined
              ? RUN_WATCH_TICK_MS
              : hostWaitAfter(this.waits.get(waitKey(taskId, watch)));
          if (resetAt !== undefined) this.waits.set(waitKey(taskId, watch), wait);
          this.update(taskId, watch, {
            ...watch,
            nextAt: Math.max(now + wait, resetAt ?? 0),
          });
          return;
        }
        await this.end(inTurn, taskId, watch, {
          kind: "run-watch",
          outcome:
            caught instanceof ForgeError && caught.failure === "not-found" ? "gone" : "unreadable",
          runId: watch.runId,
          name: watch.name,
          problem: caught instanceof ForgeError ? caught.message : "The host did not answer.",
        });
        return;
      }
      // A close or a crewmate read during this request owns the newer facts.
      if (!this.current(taskId, watch)) return;
      this.waits.delete(waitKey(taskId, watch));
      // What this read observed: the checks cell at the read's own time and
      // any failed jobs for the repair ledger. An ordinary read saves them
      // with its next read in one write (INF-2220); a read that wakes the
      // crewmate saves them before the wake goes out.
      const delivery = this.host.tasks.get(taskId)?.delivery;
      const runChecks = runChecksOf(delivery, read.run, now);
      const ciRepair = runFailuresOf(delivery, read);
      const observed: ChangeEvidenceUpdate = {
        ...(runChecks ? { runChecks } : {}),
        ...(ciRepair ? { ciRepair } : {}),
      };
      const reading = watchReadingOf(watch, read, now);
      // A run waiting in its CI's queue asks whether another run of the
      // project runs meanwhile: only then is the wait not the bound's to count.
      const waiting = reading?.state === "queued" && jobsQueued(read.list.jobs);
      const held =
        waiting && this.host.othersRunning
          ? await inTurn(this.host.othersRunning(taskId, { run: read.run.id }, now))
          : false;
      if (!this.current(taskId, watch)) return;
      const queue = queueAfter(watch.queue, watch.since, now, waiting, held);
      const current: RunWatch = {
        ...watch,
        attempt: read.run.attempt,
        name: read.run.name,
        ...(reading ? { reading } : {}),
        queue,
      };
      const failed = failedRunJobs(read.list);
      const finished = runFinished(read.run);
      const timedOut = watchTimedOut({
        since: watch.since,
        now,
        boundMs: RUN_WATCH_BOUND_MS,
        queue,
        waiting,
        held,
      });
      const firstFailure = !watch.failureSeen && failed.length > 0;
      // Read only for a wake: what the app knows of the batch this run checks.
      const batch = finished || firstFailure ? this.host.batchOf?.(taskId, read.run) : undefined;
      const facts = {
        kind: "run-watch" as const,
        runId: read.run.id,
        name: read.run.name,
        attempt: read.run.attempt,
        jobs: failed,
        complete: read.list.complete,
        ...(batch ? { batch } : {}),
      };
      if (finished || timedOut || firstFailure) this.record(taskId, observed);
      if (finished) {
        const conclusion = read.run.conclusion;
        await this.end(inTurn, taskId, current, {
          ...facts,
          outcome:
            conclusion === "success"
              ? "passed"
              : conclusion === "cancelled" || conclusion === "canceled"
                ? "cancelled"
                : "failed",
          state: conclusion ?? read.run.status,
        });
        return;
      }
      if (timedOut) {
        await this.end(inTurn, taskId, current, {
          ...facts,
          outcome: "timed-out",
          watchedMs: now - watch.since,
          ...(queue.waitedMs > 0
            ? {
                queuedMs: queue.waitedMs,
                ...(waiting && read.list.jobs.every((job) => QUEUED_JOB_STATES.has(job.status))
                  ? { notStarted: true as const }
                  : {}),
              }
            : {}),
        });
        return;
      }
      if (firstFailure) {
        const once = runWatchOnce(watch, "failure");
        if (!this.host.inbox.woken(taskId, once)) {
          await inTurn(
            this.host.steer(taskId, { facts: { ...facts, outcome: "first-failure" }, once }),
          );
        }
        // A turn woken above may already have taken its own reading.
        if (!this.current(taskId, watch)) return;
        current.failureSeen = true;
      }
      this.update(
        taskId,
        watch,
        { ...current, nextAt: now + RUN_WATCH_TICK_MS },
        firstFailure ? {} : observed,
      );
    } finally {
      this.reading.delete(key);
    }
  }

  private current(taskId: string, watch: RunWatch): boolean {
    const task = this.host.tasks.get(taskId);
    return (
      !!task &&
      !TaskService.isClosed(task) &&
      task.delivery?.runWatches?.some(
        (w) => w.runId === watch.runId && w.since === watch.since && w.nextAt === watch.nextAt,
      ) === true
    );
  }

  private record(taskId: string, observed: ChangeEvidenceUpdate): void {
    if (Object.keys(observed).length > 0)
      this.host.tasks.delivery.recordChangeEvidence(taskId, observed);
  }

  /** Schedules the watch's next read, with what this read observed in the same write. */
  private update(
    taskId: string,
    watch: RunWatch,
    next: RunWatch,
    observed: ChangeEvidenceUpdate = {},
  ): void {
    if (!this.current(taskId, watch)) return;
    const watches = this.host.tasks.get(taskId)?.delivery?.runWatches ?? [];
    this.host.tasks.delivery.recordChangeEvidence(taskId, {
      ...observed,
      runWatches: watches.map((w) => (w.runId === watch.runId ? next : w)),
    });
  }

  private clear(taskId: string, watch: RunWatch): void {
    if (!this.current(taskId, watch)) return;
    const watches = this.host.tasks.get(taskId)?.delivery?.runWatches ?? [];
    this.host.tasks.delivery.recordChangeEvidence(taskId, {
      runWatches: watches.filter((w) => w.runId !== watch.runId),
    });
    this.host.tasks.note(
      taskId,
      said("recordNoteCrewRunWatchStopped", { name: watch.name, run: String(watch.runId) }),
      { news: false },
    );
  }

  private async end(
    inTurn: <T>(answer: Promise<T>) => Promise<T>,
    taskId: string,
    watch: RunWatch,
    facts: Extract<TypedWake["facts"], { kind: "run-watch" }>,
  ): Promise<void> {
    const once = runWatchOnce(watch, "end");
    if (!this.host.inbox.woken(taskId, once)) {
      this.host.tasks.turns.endIdle(taskId);
      await inTurn(this.host.steer(taskId, { facts, once }));
    }
    this.clear(taskId, watch);
  }
}
