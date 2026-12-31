import type { TaskRecord } from "../storage/taskRecords";
import { standingDependencyWaits } from "../tasks/dependencyWaits";
import { TaskService } from "../tasks/taskService";
import type { TaskWait } from "./idleDependencySteers";
import type { IdleLadderHost } from "./idleLadder";
import type { Witnesses } from "./reportSort";

/**
 * What a started task waits on that is another task, and what waits on it:
 * the typed waits a report or a link declared, the work each leads to, and
 * the ones whose work closed. The ladder (`idleLadder.ts`) reads it for its
 * witnesses and its sweep, and the report's sort and the heartbeat's
 * standing list for the tasks to name.
 */
export class TaskWaits {
  private readonly dependencyFact = Symbol("idle dependency waits");
  private readonly liveWaitFact = Symbol("idle live dependency waits");

  constructor(private readonly host: Pick<IdleLadderHost, "tasks" | "putOffAwaits">) {}

  /**
   * A wait on work nobody has started is the Firstmate's to start (FI3-671);
   * a wait on work underway, with nothing unstarted beside it, moves on its
   * own: the sweep resumes it when that work closes (FI3-250). A wait whose
   * unstarted work is all work the captain stopped waits on the captain
   * (INF-6853's no-hold choice): starting it is theirs, so it is no wake
   * asking the first mate to start it.
   */
  waitWitnesses(
    record: TaskRecord,
  ): Pick<Witnesses, "waitsOnUnstarted" | "waitsOnUnderway" | "waitsOnStopped"> {
    const waits = this.awaited(record);
    const unstarted = this.unstartedWaits(record);
    const stopped =
      unstarted.length > 0 &&
      unstarted.every((task) => this.host.tasks.starts.startIsCaptains(task));
    return {
      waitsOnUnstarted: unstarted.length > 0 && !stopped,
      waitsOnUnderway: unstarted.length === 0 && waits.length > 0,
      ...(stopped ? { waitsOnStopped: true } : {}),
    };
  }

  /**
   * Every typed wait a task stands on, with how it was declared and when it
   * began: a task its standing baseline wait names (FI3-671), and every
   * task a `blocks` edge runs from (a `blocks_me` follow-up, a link the
   * Firstmate made). Host delivery machinery (a review) never counts: its
   * own verdict moves its builder.
   */
  private dependencyWaits(record: TaskRecord): TaskWait[] {
    return this.host.tasks.projectedFact(record, this.dependencyFact, () =>
      this.readDependencyWaits(record),
    );
  }

  private readDependencyWaits(record: TaskRecord): TaskWait[] {
    const tasks = this.host.tasks;
    const blocks = tasks.graph.linksTo(record.id).flatMap((link): TaskWait[] => {
      const task = link.type === "blocks" ? tasks.get(link.fromId) : undefined;
      return task ? [{ task, since: link.createdAt, kind: "blocks" }] : [];
    });
    return [...this.baselineWaits(record), ...blocks].filter(
      (wait) => !TaskService.isDeliveryChild(wait.task),
    );
  }

  private baselineWaits(record: TaskRecord): TaskWait[] {
    return standingDependencyWaits(this.host.tasks, record.delivery).map(
      (wait): TaskWait => ({ ...wait, kind: "baseline" }),
    );
  }

  /**
   * The work a task waits on that only a start begins (FI3-671), from both
   * typed waits: a task its standing baseline wait names, and a blocker
   * holding its close. Closed work is not waiting to start, including a
   * dropped baseline dependency; its close already resumes the waiter. A
   * named task that cannot start until its own blockers close stands for
   * those blockers (the wait chain, INF-1428): the work only a start begins
   * is whatever that chain reaches, so a chain that ends in work underway
   * names nothing here.
   */
  unstartedWaits(record: TaskRecord): TaskRecord[] {
    return [
      ...new Map(
        this.awaited(record)
          .flatMap((task) => this.chainOf(task, new Set([record.id])).unstarted)
          .map((task) => [task.id, task]),
      ).values(),
    ];
  }

  /**
   * The work a task waits on that is underway, or queued to start by itself
   * (FI3-250): live, and not something only a start begins - or a task
   * that cannot start until its own blockers close, every one of them
   * underway in turn (the wait chain, INF-1428). The task moves again when
   * it closes, or the chain's next report says what needs a start.
   */
  underwayWaits(record: TaskRecord): TaskRecord[] {
    return uniqueTasks(this.liveWaits(record)).filter(
      (task) => this.chainOf(task, new Set([record.id])).unstarted.length === 0,
    );
  }

  /**
   * The live work a task waits on, each once: its typed waits, and the tasks
   * its put-offs wait to close (INF-3846 piece 3), which only a start may
   * begin like any other wait.
   */
  private awaited(record: TaskRecord): TaskRecord[] {
    const waits = uniqueTasks(this.liveWaits(record));
    const seen = new Set([record.id, ...waits.map((task) => task.id)]);
    for (const task of this.host.putOffAwaits?.(record.id) ?? []) {
      if (seen.has(task.id) || !TaskService.blockerHoldsClose(task)) continue;
      seen.add(task.id);
      waits.push(task);
    }
    return waits;
  }

  /**
   * The typed waits whose work is still live. Every posture read asks this,
   * so it reads only the live blockers: a long record links many closed
   * ones into live work, and composing each of them on every read froze the
   * app (INF-2342, INF-2457). The sweep's resume reads the closed ones
   * (`endedWaits`).
   */
  liveWaits(record: TaskRecord): TaskWait[] {
    return this.host.tasks.projectedFact(record, this.liveWaitFact, () =>
      this.readLiveWaits(record),
    );
  }

  private readLiveWaits(record: TaskRecord): TaskWait[] {
    const blocks = this.host.tasks.graph
      .liveBlocks(record.id)
      .map(({ link, task }): TaskWait => ({ task, since: link.createdAt, kind: "blocks" }));
    return [...this.baselineWaits(record), ...blocks].filter(
      ({ task }) => TaskService.blockerHoldsClose(task) && !TaskService.isDeliveryChild(task),
    );
  }

  /**
   * Where a live wait on `task` leads (INF-1428): work underway moves by
   * itself; an open task that cannot start until its own blockers close
   * waits on them, read the same way; anything else only a start begins,
   * including an open task a dropped blocker holds, which nothing will
   * free. A task already on the path is not followed again, so a cycle
   * ends on the task that closes it, which only a start begins.
   */
  private chainOf(task: TaskRecord, path: ReadonlySet<string>): { unstarted: TaskRecord[] } {
    const tasks = this.host.tasks;
    if (!tasks.graph.awaitsStart(task)) return { unstarted: [] };
    if (task.status !== "open") return { unstarted: [task] };
    const blockers = tasks.graph.waitingOn(task.id);
    if (blockers.length === 0 || blockers.some((blocker) => blocker.status === "dropped"))
      return { unstarted: [task] };
    const onPath = new Set([...path, task.id]);
    const ahead = blockers.filter((blocker) => !onPath.has(blocker.id));
    if (ahead.length === 0) return { unstarted: [task] };
    return { unstarted: ahead.flatMap((blocker) => this.chainOf(blocker, onPath).unstarted) };
  }

  /**
   * The started work waiting on this task through a recorded wait (INF-735,
   * INF-3167): every active task a `blocks` link from it reaches, whoever
   * recorded it. Its report may carry what that work waits for, which only
   * the Firstmate can judge and pass on; the close that ends the wait may
   * be days away. A baseline wait is a wait on its merge alone, and its
   * close still ends it.
   */
  heldOn(record: TaskRecord): TaskRecord[] {
    return this.host.tasks.graph.activeWaiters(record.id);
  }

  /**
   * The waits whose work closed while the task waited on it (FI3-250): the
   * task it named is done or dropped, and it closed after the wait began
   * and after the task started - so a continuation its origin's close
   * started is no resume - and the task has not gone idle since, so a turn
   * that already ran past the close is not told it again. A baseline wait
   * outranks a link naming the same work: its words say more.
   */
  endedWaits(record: TaskRecord): TaskWait[] {
    const ended = new Map<string, TaskWait>();
    for (const wait of this.dependencyWaits(record)) {
      const closedAt = wait.task.closedAt;
      if (!TaskService.isClosed(wait.task) || closedAt == null) continue;
      if (closedAt < Math.max(wait.since ?? 0, record.startedAt ?? 0)) continue;
      if (record.idleSince != null && record.idleSince > closedAt) continue;
      if (ended.get(wait.task.id)?.kind !== "baseline") ended.set(wait.task.id, wait);
    }
    return [...ended.values()];
  }
}

function uniqueTasks(waits: readonly TaskWait[]): TaskRecord[] {
  return [...new Map(waits.map(({ task }) => [task.id, task])).values()];
}
