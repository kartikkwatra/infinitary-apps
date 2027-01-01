/**
 * What stops and restarts a lane that no turn can serve (docs/inbox.md, "Stuck
 * at its provider", "A computer that cannot reach the provider" and "A turn the
 * app stops under twice"): which rows each answer touches, and which it leaves.
 */
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import type { AppDatabase } from "./db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "./inboxStore";

const NOW = 1_000_000;
const EARLIER = 400_000;
const LATER = 1_600_000;

/** What a hold, an answer or a move may change on a row. */
type Marks = {
  delivered_at: number | null;
  escalated_at: number | null;
  attempts: number;
  failures: number;
  failing_since: number | null;
  next_attempt_at: number | null;
  refusals: number;
  stuck_at: number | null;
  stuck_crashes: number | null;
};

const FRESH: Marks = {
  delivered_at: null,
  escalated_at: null,
  attempts: 0,
  failures: 0,
  failing_since: null,
  next_attempt_at: null,
  refusals: 0,
  stuck_at: null,
  stuck_crashes: null,
};
const STUCK = { stuck_at: EARLIER };
const CRASH_HELD = { stuck_at: EARLIER, stuck_crashes: 2 };
const FAILING = {
  attempts: 1,
  failures: 3,
  failing_since: EARLIER,
  next_attempt_at: LATER,
  refusals: 2,
};
/** Refused once and waiting out its grace, with no provider failure. */
const IN_GRACE = { attempts: 1, next_attempt_at: LATER };

function setup() {
  const db = freshDatabase();
  const clock = { now: NOW };
  return { db, clock, inbox: new InboxStore(db, { now: () => clock.now }) };
}

function put(
  db: AppDatabase,
  inbox: InboxStore,
  recipient: string,
  marks: Partial<Marks> = {},
): number {
  const id = inbox.enqueue(recipient, "guidance");
  for (const [column, value] of Object.entries(marks))
    db.prepare(`UPDATE inbox SET ${column} = ? WHERE id = ?`).run(value, id);
  return id;
}

/** Every mix of in flight, set aside, in its grace or failing, and stuck at the provider or held after crashes. */
const MIXES: Marks[] = [{}, { delivered_at: EARLIER }].flatMap((flight) =>
  [{}, { escalated_at: EARLIER }].flatMap((aside) =>
    [{}, IN_GRACE, FAILING].flatMap((tried) =>
      [{}, STUCK, CRASH_HELD].map((held) => ({
        ...FRESH,
        ...flight,
        ...aside,
        ...tried,
        ...held,
      })),
    ),
  ),
);

const waits = (row: Marks) => row.delivered_at === null && row.escalated_at === null;

describe("a lane no turn can serve", () => {
  it.each<{
    name: string;
    act: (inbox: InboxStore, lane: string) => unknown;
    touches: (row: Marks) => boolean;
    to: Partial<Marks>;
  }>([
    {
      name: "holding it stuck keeps every waiting row, and a row already stuck keeps its time",
      act: (inbox, lane) => inbox.holds.holdStuck(lane),
      touches: (row) => waits(row) && row.stuck_at === null,
      to: { stuck_at: NOW },
    },
    {
      name: "holding it after crashes keeps the count beside the time",
      act: (inbox, lane) => inbox.holds.holdStuck(lane, 2),
      touches: (row) => waits(row) && row.stuck_at === null,
      to: { stuck_at: NOW, stuck_crashes: 2 },
    },
    {
      name: "an answer makes its held rows due and keeps the same-words count",
      act: (inbox, lane) => inbox.holds.unstick(lane),
      touches: (row) => row.stuck_at !== null,
      to: { stuck_at: null, stuck_crashes: null, next_attempt_at: null },
    },
    {
      name: "the provider serving again clears its failures and leaves a crash hold",
      act: (inbox, lane) => inbox.holds.endOutage(lane),
      touches: (row) =>
        row.delivered_at === null &&
        row.stuck_crashes === null &&
        (row.failures > 0 || row.stuck_at !== null),
      to: { failures: 0, failing_since: null, next_attempt_at: null, refusals: 0, stuck_at: null },
    },
    {
      name: "its computer reaching the provider again makes a failing row due, its failures kept",
      act: (inbox, lane) => inbox.holds.retryNow(lane),
      touches: (row) => waits(row) && row.stuck_at === null && row.failures > 0,
      to: { next_attempt_at: null },
    },
    {
      name: "a move asked for gives the new provider the whole budget and answers every hold",
      act: (inbox, lane) => inbox.holds.movedProvider(lane),
      touches: waits,
      to: {
        attempts: 0,
        failures: 0,
        failing_since: null,
        next_attempt_at: null,
        stuck_at: null,
        stuck_crashes: null,
      },
    },
    {
      name: "a move the host made by itself leaves a crash hold",
      act: (inbox, lane) => inbox.holds.movedProvider(lane, { keepCrashHold: true }),
      touches: (row) => waits(row) && row.stuck_crashes === null,
      to: { attempts: 0, failures: 0, failing_since: null, next_attempt_at: null, stuck_at: null },
    },
  ])("$name", ({ act, touches, to }) => {
    const { db, inbox } = setup();
    const ids = MIXES.map((marks) => put(db, inbox, "task-1", marks));
    const other = put(db, inbox, "task-2", { ...FAILING, ...STUCK });
    act(inbox, "task-1");
    const columns = Object.keys(FRESH).join(", ");
    const read = db.prepare(`SELECT ${columns} FROM inbox WHERE id = ?`);
    expect(ids.map((id) => read.get(id))).toEqual(
      MIXES.map((row) => (touches(row) ? { ...row, ...to } : row)),
    );
    expect(read.get(other)).toEqual({ ...FRESH, ...FAILING, ...STUCK });
    db.close();
  });

  it("counts a refusal in a row only while the provider's words stay the same", () => {
    const { db, inbox } = setup();
    const id = inbox.enqueue("task-1", "guidance");
    const fail = (refusal?: string) => {
      inbox.markDelivered([id]);
      return inbox.holds.releaseAfterProviderFailure(
        [id],
        refusal === undefined ? {} : { refusal },
      );
    };
    expect(fail("model not found")).toEqual({ failures: 1, refusals: 1 });
    expect(fail("model not found")).toEqual({ failures: 2, refusals: 2 });
    expect(fail("new terms")).toEqual({ failures: 3, refusals: 1 });
    expect(fail()).toEqual({ failures: 4, refusals: 0 });
    expect(fail("new terms")).toEqual({ failures: 5, refusals: 1 });
    db.close();
  });

  it("reads as stuck since its first held row, by the rows that wait alone", () => {
    const { db, inbox } = setup();
    put(db, inbox, "task-1", { stuck_at: 1, delivered_at: EARLIER, refusals: 9 });
    put(db, inbox, "task-1", { stuck_at: 2, escalated_at: EARLIER, refusals: 8 });
    expect(inbox.holds.stuck("task-1")).toBeUndefined();
    put(db, inbox, "task-1", { stuck_at: NOW, refusals: 3 });
    put(db, inbox, "task-1", { stuck_at: EARLIER, refusals: 1 });
    expect(inbox.holds.stuck("task-1")).toEqual({ since: EARLIER, refusals: 3 });
    db.close();
  });

  it("lists only the lanes held after crashes, each since its first held row", () => {
    const { db, inbox } = setup();
    put(db, inbox, "task-1", STUCK);
    put(db, inbox, "task-2", { stuck_at: NOW, stuck_crashes: 2 });
    put(db, inbox, "task-2", { stuck_at: EARLIER, stuck_crashes: 2 });
    put(db, inbox, "task-3", { ...CRASH_HELD, delivered_at: NOW });
    put(db, inbox, "task-4", { ...CRASH_HELD, escalated_at: NOW });
    expect(inbox.holds.crashHolds()).toEqual([{ recipient: "task-2", since: EARLIER, crashes: 2 }]);
    db.close();
  });

  it("reads an outage from its first failure, a row set aside left out", () => {
    const { db, inbox } = setup();
    put(db, inbox, "task-1", { failures: 7, failing_since: 1, escalated_at: NOW });
    expect(inbox.holds.outage("task-1")).toEqual({ failures: 0, since: null });
    put(db, inbox, "task-1", { failures: 1, failing_since: NOW });
    put(db, inbox, "task-1", { failures: 2, failing_since: EARLIER });
    expect(inbox.holds.outage("task-1")).toEqual({ failures: 2, since: EARLIER });
    db.close();
  });

  it("says whether an answer found it held, and whether it goes on once its provider serves again", () => {
    const { db, inbox } = setup();
    put(db, inbox, "stuck", STUCK);
    put(db, inbox, "crashed", CRASH_HELD);
    put(db, inbox, "free");
    expect(inbox.holds.endOutage("stuck")).toBe(true);
    expect(inbox.holds.endOutage("crashed")).toBe(false);
    expect(inbox.holds.endOutage("free")).toBe(true);
    expect(inbox.holds.unstick("crashed")).toBe(true);
    expect(inbox.holds.unstick("free")).toBe(false);
    db.close();
  });

  it("starts a waiting lane's crash count again after a stop in order, and keeps a held lane's", () => {
    const { db, inbox } = setup();
    const crashes = (recipient: string) => inbox.allFor(recipient).map((row) => row.crashes);
    const cut = (recipient: string) => {
      const id = inbox.enqueue(recipient, "guidance");
      inbox.markDelivered([id]);
      inbox.holds.releaseCut([id], { unexpected: true });
    };
    cut("waiting");
    cut("held");
    cut("held");
    inbox.holds.resetInFlight();
    expect(crashes("waiting")).toEqual([0]);
    expect(crashes("held")).toEqual([1, 2]);
    db.close();
  });

  it("counts an unexpected end from its live rows, never a row set aside", () => {
    const { db, inbox } = setup();
    const aside = inbox.enqueue("task-1", "guidance");
    inbox.markDelivered([aside]);
    inbox.holds.releaseCut([aside], { unexpected: true });
    inbox.markEscalated(aside);
    const next = inbox.enqueue("task-1", "more guidance");
    inbox.markDelivered([next]);
    expect(inbox.holds.releaseCut([next], { unexpected: true })).toEqual({ held: false });
    expect(inbox.get(next)?.crashes).toBe(1);
    db.close();
  });

  it("tells whoever keeps a reading of the inbox when a lane is held, answered or due again", () => {
    const { db, inbox } = setup();
    const id = put(db, inbox, "task-1", FAILING);
    const told = (act: () => unknown) => {
      const before = inbox.changeSeq();
      act();
      return inbox.changeSeq() > before;
    };
    expect(told(() => inbox.holds.retryNow("task-1"))).toBe(true);
    expect(told(() => inbox.holds.holdStuck("task-1"))).toBe(true);
    expect(told(() => inbox.holds.unstick("task-1"))).toBe(true);
    expect(told(() => inbox.holds.endOutage("task-1"))).toBe(true);
    expect(told(() => inbox.holds.movedProvider("task-1"))).toBe(true);
    expect(told(() => inbox.holds.answered("task-1"))).toBe(false);
    inbox.markDelivered([id]);
    expect(told(() => inbox.holds.resetInFlight([], { unexpected: true }))).toBe(true);
    expect(told(() => inbox.holds.answered("task-1"))).toBe(true);
    inbox.markDelivered([id]);
    expect(told(() => inbox.holds.releaseCut([id]))).toBe(true);
    expect(told(() => inbox.holds.stuck(FIRSTMATE_RECIPIENT))).toBe(false);
    db.close();
  });
});
