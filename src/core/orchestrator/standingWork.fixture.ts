import type { BatchRecord } from "@shared/batches";
import type Database from "better-sqlite3";
import { expect } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { CardStore } from "../storage/cardStore";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { IdleLadder, type IdleLadderHost } from "./idleLadder";
import { standingWork } from "./standingWork";

export const HOUR = 60 * 60_000;
/** Nov 17, 2026, 7:11 PM UTC: when INF-4734 was filed and parked. */
export const T0 = Date.UTC(2026, 10, 17, 19, 11);

interface StandingWorkFixture {
  db: Database.Database;
  cards: CardStore;
  tasks: TaskService;
  inbox: InboxStore;
  waits: IdleLadder;
  projects: { id: string; name: string; batch?: BatchRecord }[];
  at(ms: number): void;
  read(): ReturnType<typeof standingWork>;
  parked(
    id: string,
    title: string,
    parentId: string,
    blockedBy?: string[],
  ): ReturnType<typeof seedTask>;
  merge(id: string): void;
  laddered(id: string): ReturnType<TaskService["turns"]["recordRecovery"]>;
}

export function fixture(ladder: Partial<IdleLadderHost> = {}): StandingWorkFixture {
  const db = freshDatabase();
  const cards = new CardStore(db);
  const clock = { now: T0 };
  const tasks = new TaskService({ db, strict: true, now: () => clock.now });
  const inbox = new InboxStore(db, { now: () => clock.now });
  const at = (ms: number) => {
    clock.now = T0 + ms;
  };
  const readOnly = () => {
    throw new Error("Reading standing work must not act on an idle task");
  };
  const waits = new IdleLadder({
    tasks,
    inbox,
    now: () => clock.now,
    openCards: () => cards.listOpen(),
    threadsAwaitingAuthor: () => [],
    runtime: () => undefined,
    servesTurn: () => false,
    bypassesSupervision: () => false,
    answerOwed: () => false,
    notifyOp: readOnly,
    recordSort: readOnly,
    steer: readOnly,
    raiseCard: readOnly,
    withdrawCard: readOnly,
    dispatchQueuedTask: readOnly,
    deliverLane: readOnly,
    wakeDeadGate: readOnly,
    completeContainers: readOnly,
    broadcastCrewCounts: readOnly,
    ...ladder,
  });
  /** The projects the list reads batch lines from. */
  const projects: StandingWorkFixture["projects"] = [];
  const read = () =>
    standingWork({ tasks, inbox, waits, repos: { list: () => projects } }, clock.now);
  /** A part filed on request that the first mate recorded the captain's stop on. */
  const parked = (id: string, title: string, parentId: string, blockedBy?: string[]) => {
    const record = seedTask(tasks, {
      id,
      title,
      parentId,
      status: "queued",
      startPolicy: "on-request",
      createdAt: clock.now,
      ...(blockedBy ? { blockedBy } : {}),
    });
    expect(tasks.starts.declareCaptainStop(id, "firstmate")).toEqual({ ok: true, changed: true });
    return record;
  };
  const merge = (id: string) =>
    tasks.close(id, { status: "done", reason: "merged", actor: "host" });
  /** The idle ladder's last rung: it raised its stall card (`raiseStallCard`) after two wakes. */
  const laddered = (id: string) =>
    tasks.turns.recordRecovery(id, { rung: 3, count: 2, at: clock.now });
  return { db, cards, tasks, inbox, waits, projects, at, read, parked, merge, laddered };
}
