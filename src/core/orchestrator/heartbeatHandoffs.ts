import type { InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { liveGates } from "../tasks/taskHolds";
import { TaskService } from "../tasks/taskService";
import { keyOrId } from "../tasks/taskWriter";
import type { AskEnding } from "./askEnding";
import type { HeartbeatWaits } from "./idleLadder";
import {
  IDLE_ROW_MS,
  STANDING_ROW_CAP,
  type StandingRow,
  type StandingWorkHost,
  standingInventory,
  standingWorkText,
} from "./standingWork";

export type HandoffHost = StandingWorkHost & {
  waits: HeartbeatWaits;
  ending: Pick<AskEnding, "openThreads" | "listedWork" | "state">;
  inbox: Pick<InboxStore, "woken" | "inspectionAt" | "noteInspection" | "recordOnce">;
};
type Cause = {
  id: string;
  since: number;
  sharedBlocker?: string;
  asks: Set<string>;
  dependants: Set<string>;
  members: Set<string>;
  rows: StandingRow[];
  signals: Set<string>;
  revisit: boolean;
};

// The cursor orders inspections only. Recompute the transition from the task and its
// witnesses after every delivery, including when the previous turn never finished.
export function heartbeatInventory(host: HandoffHost, now: number) {
  const { tasks } = host;
  return tasks.readProjection(() => {
    const asks = host.ending.openThreads(true);
    const missing = new Map<string, number>();
    const covered = new Map<string, Set<string>>();
    for (const thread of asks) {
      const ask = thread.ask;
      if (ask.turnState === "open") continue;
      const seen = new Set<string>();
      const pending = host.ending
        .listedWork(thread)
        .filter((t) => !TaskService.isClosed(t))
        .map((t) => t.id);
      if (
        !pending.length &&
        now - ask.at >= IDLE_ROW_MS &&
        host.ending.state(thread).kind === "missing"
      )
        missing.set(ask.id, ask.at);
      while (pending.length) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const group = covered.get(id) ?? new Set<string>();
        group.add(ask.id);
        covered.set(id, group);
        for (const edge of tasks.graph.liveBlocks(id)) pending.push(edge.task.id);
      }
    }
    const inventory = standingInventory(host, now);
    const causes = new Map<string, Cause>();
    const group = (id: string, since: number) => {
      const c: Cause = causes.get(id) ?? {
        id,
        since,
        asks: new Set<string>(),
        dependants: new Set<string>(),
        members: new Set<string>(),
        rows: [],
        signals: new Set<string>(),
        revisit: false,
      };
      c.since = Math.min(since, c.since);
      causes.set(id, c);
      return c;
    };
    for (const [ask, since] of missing) {
      const c = group(`ask:${ask}`, since);
      c.asks.add(ask);
      c.signals.add("no work or reachable answer");
      c.revisit = true;
    }
    const cause = (id: string, task: TaskRecord, since: number) => {
      const c = group(id, since);
      c.members.add(keyOrId(task));
      for (const ask of covered.get(task.id) ?? []) c.asks.add(ask);
      for (const waiter of tasks.graph.liveWaiters(task.id)) c.dependants.add(keyOrId(waiter));
      return c;
    };
    const decisions = new Map<string, boolean>();
    const asked = (taskId: string) => {
      if (!decisions.has(taskId))
        decisions.set(taskId, host.waits.witnesses(taskId, now).decisionCardOpen);
      return decisions.get(taskId);
    };
    const paused = (causeId: string, taskId: string, changed: boolean, blockerId?: string) => {
      const last = host.inbox.inspectionAt(causeId);
      return (
        last !== undefined &&
        (changed || now - last >= IDLE_ROW_MS) &&
        (asked(taskId) || (blockerId !== undefined && asked(blockerId)))
      );
    };
    for (const row of inventory.rows) {
      const task = tasks.get(row.taskId)!;
      const wait =
        row.kind === "idle" || row.kind === "passed-over"
          ? tasks.turns.newestReportWait(task.id)
          : undefined;
      if (
        wait?.workWait?.end &&
        host.waits.declaredOutside(task) &&
        (row.kind !== "passed-over" || wait.at > row.since)
      )
        continue;
      const blocker =
        row.kind === "linked-wait" && row.waits.length === 1
          ? row.waits[0]
          : row.kind === "passed-over" && row.place === "line"
            ? row.behind
            : undefined;
      const root = blocker?.taskId ?? task.id;
      if (paused(root, task.id, row.new, blocker?.taskId)) continue;
      const c = cause(root, task, row.since);
      if (blocker) c.sharedBlocker = blocker.key;
      if (
        row.kind === "parked-part" &&
        row.prerequisitesClosed &&
        now - row.since >= IDLE_ROW_MS &&
        tasks.graph.liveWaiters(task.id).some((waiter) => waiter.parentId !== task.parentId)
      ) {
        c.signals.add("stopped prerequisite blocks another plan; no remaining linked prerequisite");
        c.revisit = true;
      }
      c.rows.push(row);
      c.signals.add(row.kind);
      c.revisit ||=
        row.kind === "idle" ||
        row.kind === "open-ended-wait" ||
        row.kind === "passed-over" ||
        (row.kind === "firstmate-task" && row.handed) ||
        (row.kind === "linked-wait" && row.waits.some((wait) => !wait.stopped));
    }
    const candidates = Array.from(covered.keys(), (id) => tasks.get(id)).filter(
      (task): task is TaskRecord => !!task,
    );
    for (const task of candidates.sort((a, b) => keyOrId(a).localeCompare(keyOrId(b)))) {
      const id = task.id;
      if (
        task.status === "active" &&
        task.activity === "idle" &&
        task.backlogSince == null &&
        liveGates(task).decision &&
        now - (task.idleSince ?? task.updatedAt) >= IDLE_ROW_MS &&
        host.waits.witnesses(id, now).captainGateOwed
      ) {
        const c = cause(id, task, task.idleSince ?? task.updatedAt);
        c.signals.add("captain gate without a reachable decision");
        c.revisit = true;
      }
      if (
        task.kind !== "work" ||
        task.status !== "open" ||
        task.startPolicy !== "on-request" ||
        !task.startNotice ||
        tasks.starts.startIsCaptains(task)
      )
        continue;
      if (tasks.graph.waitingOn(id).length) continue;
      const blockers = tasks.graph.blockers(id);
      const closed = tasks.graph.latestBlockerClose(id);
      if ((closed ?? -Infinity) < task.updatedAt && now - task.updatedAt < IDLE_ROW_MS) continue;
      const common = blockers.length === 1 ? `start-after:${blockers[0]!.id}` : id;
      if (paused(common, task.id, false)) continue;
      const c = cause(common, task, task.updatedAt);
      if (blockers.length === 1) c.sharedBlocker = keyOrId(blockers[0]!);
      c.signals.add("previous start did not begin; no remaining blocking task");
      c.revisit = true;
    }
    const { page, more } = duePage(
      Array.from(causes.values(), (c) => ({ c, last: host.inbox.inspectionAt(c.id) })),
      now,
    );
    const groups = page.map(({ c, last }) => ({
      row: c.rows.find((r) => r.taskId === c.id) ?? c.rows[0],
      evidence: {
        open_asks: [...c.asks].sort().slice(0, STANDING_ROW_CAP),
        work: [...c.members].slice(0, STANDING_ROW_CAP),
        signals: [...c.signals],
        ...(c.sharedBlocker ? { shared_blocker: c.sharedBlocker } : {}),
        ...(c.members.size > STANDING_ROW_CAP ? { work_total: c.members.size } : {}),
        ...(c.asks.size > STANDING_ROW_CAP ? { open_ask_total: c.asks.size } : {}),
        ...(c.dependants.size > STANDING_ROW_CAP ? { blocks_total: c.dependants.size } : {}),
        blocks: [...c.dependants].sort().slice(0, STANDING_ROW_CAP),
        ...(last !== undefined ? { previous_inspection: new Date(last).toISOString() } : {}),
      },
    }));
    return {
      due: page.length > 0,
      text: () =>
        standingWorkText(tasks, { ...inventory, rows: [], more }, now, {
          openAsks: asks.length,
          groups,
        }),
      seen: () => {
        for (const [i, { c }] of page.entries()) {
          host.inbox.noteInspection(c.id, now);
          const shown = new Set(groups[i]!.evidence.work);
          for (const row of c.rows)
            if (row.new && shown.has(row.key)) host.inbox.recordOnce(row.taskId, row.once);
        }
      },
    };
  });
}

export function duePage<
  T extends Pick<Cause, "id" | "since" | "asks" | "dependants" | "rows" | "revisit">,
>(inspections: { c: T; last: number | undefined }[], now: number, cap = STANDING_ROW_CAP) {
  const due = inspections.filter(
    ({ c, last }) =>
      c.rows.some((r) => r.new) || (c.revisit && (last === undefined || now - last >= IDLE_ROW_MS)),
  );
  due.sort(
    (a, b) =>
      (a.last ?? a.c.since) - (b.last ?? b.c.since) ||
      Number(!!b.c.asks.size) - Number(!!a.c.asks.size) ||
      b.c.dependants.size - a.c.dependants.size ||
      a.c.since - b.c.since ||
      a.c.id.localeCompare(b.c.id),
  );
  return { page: due.slice(0, cap), more: Math.max(0, due.length - cap) };
}
