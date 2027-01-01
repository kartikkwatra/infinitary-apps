import type { LoadDemand, LoadRun, LoadSnapshot } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import { WaitingMoves } from "./waitingMoves";
import { ALL, GIB, MINUTE, OTHER, ROOM, waitingWorld, worldRecord } from "./waitingMovesTestKit";

/**
 * The rule INF-16603's plan names for its part 3: a task moves for a wait only
 * after 30 minutes, to a computer that may take it and has room, never when
 * its computer was named or kept; and "at most one such move per task per
 * quarter hour. A moved task is moved again only after a new 30-minute wait."
 * INF-23736's plan, part 2, adds which computer has room: one where no run
 * waits, with the room its line has left beside its running runs, or, where
 * that line gives no figure (its scheduler off), an empty line; and never one
 * whose work hours end within 30 minutes.
 * Checked on the real sweep over every combination of one look's facts, then
 * over every run of four looks at one task. That a move asked mid-turn waits
 * for the turn's end is the move path's, in `taskMoves.waiting.test.ts`.
 */
const NOW = Date.parse("2026-12-22T10:00:00Z");
/** What a line says it has left, less than the computer's reading alone would give. */
const LEFT: LoadDemand = { cpu: 2.5, memoryBytes: 5 * GIB };

const run = (over: Partial<LoadRun>): LoadRun => ({
  id: "9fd82a8b-7d71-4f44-a0e1-c3f008e55611",
  taskId: "ledger",
  demand: { cpu: 1, memoryBytes: GIB },
  state: "waiting",
  ahead: 0,
  ...over,
});
const going = run({ taskId: "meter", state: "running", ageMs: 1 });
const queued = run({ taskId: "meter", ageMs: 1 });

/** The other computer's line, with the most one more run may take there. */
type Line = { runs: LoadRun[]; room?: LoadDemand; most: LoadDemand; unread?: true };
const line = (load: LoadSnapshot, more: { unread?: true } = {}): Line => ({
  ...load,
  most: load.room ?? ALL,
  ...more,
});

/** Each fact's values, the ones that allow a move marked `true`. */
const FACTS = {
  switchOn: [
    [true, true],
    [false, false],
  ],
  waited: [
    [30 * MINUTE, true],
    [30 * MINUTE - 1, false],
  ],
  automatic: [
    [true, true],
    [false, false],
  ],
  kept: [
    [false, true],
    [true, false],
  ],
  stays: [
    [undefined, true],
    [OTHER, true],
    [null, false],
  ],
  movable: [
    [true, true],
    [false, false],
  ],
  holds: [
    ["none", true],
    ["review", false],
    ["running", false],
  ],
  asked: [
    [undefined, true],
    [15 * MINUTE, true],
    [15 * MINUTE - 1, false],
  ],
  takesWork: [
    [true, true],
    [false, false],
  ],
  hoursLeft: [
    [30 * MINUTE + 1, true],
    [30 * MINUTE, false],
  ],
  line: [
    [line({ runs: [], room: LEFT }), true],
    [line({ runs: [going], room: LEFT }), true],
    [line({ runs: [] }), true],
    [line({ runs: [going] }), false],
    [line({ runs: [going, queued], room: LEFT }), false],
    [line({ runs: [], room: LEFT }, { unread: true }), false],
  ],
  pressure: [
    ["normal", true],
    ["warning", false],
  ],
  // Past the most one more run may take there.
  over: [
    [{ cpu: 0, memoryBytes: 0 }, true],
    [{ cpu: 0.01, memoryBytes: 0 }, false],
    [{ cpu: 0, memoryBytes: 1 }, false],
  ],
  able: [
    [true, true],
    [false, false],
  ],
  choice: [
    ["go", true],
    ["stay", false],
  ],
} as const;
type Key = keyof typeof FACTS;
type Look = { [K in Key]: (typeof FACTS)[K][number][0] };

function* everyLook(): Generator<{ look: Look; allowed: boolean }> {
  const keys = Object.keys(FACTS) as Key[];
  const at = keys.map(() => 0);
  for (;;) {
    const picked = keys.map((key, index) => FACTS[key][at[index] as number] as [unknown, boolean]);
    yield {
      look: Object.fromEntries(keys.map((key, index) => [key, picked[index]?.[0]])) as Look,
      allowed: picked.every(([, allows]) => allows),
    };
    let index = 0;
    while (index < keys.length) {
      at[index] = (at[index] as number) + 1;
      if ((at[index] as number) < FACTS[keys[index] as Key].length) break;
      at[index] = 0;
      index += 1;
    }
    if (index === keys.length) return;
  }
}

async function movesOf(look: Look): Promise<(string | null)[]> {
  const record = {
    id: "ledger",
    priority: 2,
    deviceId: null,
    shape: {
      wait_move: {
        ...(look.asked === undefined ? {} : { asked: NOW - look.asked }),
        ...(look.stays === undefined ? {} : { stays: look.stays }),
      },
    },
  } as unknown as TaskRecord;
  const view: ComputerResourcesView = {
    computers: [
      {
        computerId: null,
        label: "Mac mini",
        reading: ROOM,
        load: {
          status: "fresh",
          ...(look.switchOn ? {} : { scheduler: "off" as const }),
          runs: [
            run({
              demand: {
                cpu: look.line.most.cpu + look.over.cpu,
                memoryBytes: look.line.most.memoryBytes + look.over.memoryBytes,
              },
              ageMs: look.waited,
            }),
            ...(look.holds === "running"
              ? [run({ id: "2c86558b-74da-425b-a0c3-81ece6074497", state: "running", ageMs: 1 })]
              : []),
          ],
        },
      },
      {
        computerId: OTHER,
        label: "MacBook Pro",
        reading: {
          ...ROOM,
          observation: {
            ...ROOM.observation,
            memory: { ...ROOM.observation.memory, memoryPressure: look.pressure },
          },
        },
        load: {
          status: look.line.unread ? "unknown" : "fresh",
          runs: look.line.runs,
          ...(look.line.room ? { room: look.line.room } : {}),
        },
      },
    ],
  };
  const moves: (string | null)[] = [];
  await new WaitingMoves({
    now: () => NOW,
    snapshot: () => view,
    takesWork: () => look.takesWork,
    inHours: (id, lastMs = 0) => id === null || look.hoursLeft > lastMs,
    task: (id) => (id === record.id ? record : undefined),
    active: () => [record],
    automatic: () => look.automatic,
    kept: () => look.kept,
    movable: () => look.movable,
    clear: () => look.holds !== "review",
    moveDestinations: async (_taskId, to) => (look.able ? to : []),
    choose: async (_record, to) => (look.choice === "go" && to[0] ? to[0] : "stays"),
    asked: () => {},
    move: async (_id, to) => {
      moves.push(to);
      return { ok: true, text: "" };
    },
  }).observe(view);
  return moves;
}

describe("one look at one waiting task", () => {
  it("moves it exactly when every fact allows it, over every combination", async () => {
    let looks = 0;
    let moved = 0;
    const wrong: Look[] = [];
    for (const { look, allowed } of everyLook()) {
      const moves = await movesOf(look);
      looks += 1;
      moved += moves.length;
      const right = allowed ? moves.length === 1 && moves[0] === OTHER : moves.length === 0;
      if (!right && wrong.length < 3) wrong.push(look);
    }
    expect(wrong).toEqual([]);
    expect(looks).toBe(2 ** 10 * 3 ** 4 * 6);
    // Two readings of `stays`, two of `asked` and three lines allow a move.
    expect(moved).toBe(12);
  }, 120_000);
});

/** Minutes to the next look: inside a quarter hour, past it, and past half an hour with the last. */
const GAPS = [14, 16, 31] as const;
/** What becomes of a move asked: it lands and its run waits there with its first join time, is refused, or still goes. */
const ENDS = ["lands", "refused", "goes"] as const;
type Step = { gap: (typeof GAPS)[number]; end: (typeof ENDS)[number] };
const STEPS: Step[] = GAPS.flatMap((gap) => ENDS.map((end) => ({ gap, end })));

describe("four looks at one task", () => {
  it("asks at most once a quarter hour, never while it moves, and again on a new computer only after a new half hour there", async () => {
    const record = worldRecord();
    let runs = 0;
    let again = 0;
    for (const first of STEPS)
      for (const second of STEPS)
        for (const third of STEPS) {
          const w = waitingWorld({ start: NOW, record });
          const id = `ledger-${runs}`;
          const joined = NOW - 45 * MINUTE;
          const row = { taskId: id, demand: { cpu: 2, memoryBytes: 4 * GIB }, joined };
          w.waits(row);
          await w.look();
          expect(w.asked).toHaveLength(1);
          let arrived: number | undefined;
          for (const { gap, end } of [first, second, third]) {
            const moving = w.tasks.get(id)?.shape?.computer_move;
            if (moving && end === "lands") {
              w.lands(id);
              w.waits(row, w.tasks.get(id)?.deviceId ?? null);
              arrived = w.clock.now;
              await w.look();
            } else if (moving && end === "refused") {
              w.tasks.placement.setComputerMove(id, null);
              w.waits(row, w.tasks.get(id)?.deviceId ?? null);
              // A run seen gone from the new computer's line begins its half hour there again once back;
              // a move refused before any look leaves its wait going on.
              if (arrived !== undefined && w.clock.now > (w.asked.at(-1)?.at as number)) {
                arrived = w.clock.now;
                await w.look();
              }
            }
            const before = w.asked.length;
            const last = w.asked.at(-1)?.at as number;
            const going = w.tasks.get(id)?.shape?.computer_move !== undefined;
            w.clock.now += gap * MINUTE;
            await w.look();
            const may =
              !going &&
              w.clock.now - last >= 15 * MINUTE &&
              (arrived === undefined || w.clock.now - arrived >= 30 * MINUTE);
            expect(w.asked.length - before).toBe(may ? 1 : 0);
          }
          runs += 1;
          if (w.asked.length > 1) again += 1;
        }
    expect(runs).toBe(9 ** 3);
    expect(again).toBeGreaterThan(0);
  }, 120_000);
});

/** What a move asked before still meets when its crewmate's turn ends, each value with the answer it alone gives. */
const LANDINGS = {
  hours: [
    [31, undefined],
    // Open now, for less than a wait's move needs.
    [30, "destination"],
    [0, "destination"],
  ],
  takesWork: [
    [true, undefined],
    [false, "destination"],
  ],
  kept: [
    [false, undefined],
    [true, "kept"],
  ],
  named: [
    [false, undefined],
    [true, "kept"],
  ],
  // A run of another task or one the app moved there, each of 2 of 8.96 processors; `silent` where
  // the line says no room.
  line: [
    ["empty", undefined],
    ["running", undefined],
    ["running silent", "destination"],
    ["waiting", "destination"],
    ["ours waiting", undefined],
    ["ours running", undefined],
    ["unread", "unread"],
  ],
  demand: [
    [6.9, undefined],
    [7, undefined],
    [9, "destination"],
  ],
} as const;

describe("a move asked for a wait, once the turn ends", () => {
  it("lands exactly where it could still be asked, over every combination", async () => {
    const shared = worldRecord();
    let landings = 0;
    for (const [hours, whenHours] of LANDINGS.hours)
      for (const [takesWork, whenTaken] of LANDINGS.takesWork)
        for (const [kept, whenKept] of LANDINGS.kept)
          for (const [named, whenNamed] of LANDINGS.named)
            for (const [line, whenLine] of LANDINGS.line)
              for (const [cpu, whenDemand] of LANDINGS.demand) {
                const w = waitingWorld({
                  start: NOW,
                  record: shared,
                  overrides: {
                    takesWork: () => takesWork,
                    inHours: (id, lastMs = 0) => id === null || hours * MINUTE > lastMs,
                  },
                });
                const id = `ledger-${landings}`;
                const other = `meter-${landings}`;
                const demand = { cpu, memoryBytes: GIB };
                w.waits({ taskId: id, demand, joined: NOW - 45 * MINUTE });
                w.tasks.placement.waitMoveAsked(id, demand);
                const ours = line.startsWith("ours");
                const running = line.includes("running");
                if (running || line.includes("waiting")) {
                  const meter = { cpu: 2, memoryBytes: GIB };
                  const row = { taskId: other, demand: meter, joined: NOW };
                  w.waits(running ? { ...row, running } : row, OTHER);
                  if (ours) {
                    w.tasks.placement.waitMoveAsked(other, meter);
                    const back = {
                      from: OTHER,
                      by: "firstmate",
                      at: NOW,
                      phase: "moving",
                    } as const;
                    w.lands(other, { ...back, to: "this-mac", waited: 40 });
                    w.lands(other, { ...back, from: "this-mac", to: OTHER, waited: 40 });
                  }
                }
                if (line === "running silent") w.silent.add(OTHER);
                if (line === "unread") w.unread.add(OTHER);
                if (kept) w.kept.add(id);
                if (named) w.named.add(id);
                const record = w.tasks.get(id);
                if (!record) throw new Error("The task is gone");
                const full = cpu === 7 && line !== "empty" ? "destination" : undefined;
                const expected =
                  whenKept ??
                  whenNamed ??
                  whenHours ??
                  (whenLine === "unread" ? "unread" : undefined) ??
                  whenTaken ??
                  whenLine ??
                  whenDemand ??
                  full;
                expect(await w.sweep.landing(record, { to: OTHER, waited: 45 })).toBe(expected);
                // One asked for the hours reads neither the line nor the room.
                expect(await w.sweep.landing(record, { to: OTHER })).toBe(
                  whenKept ?? whenNamed ?? (hours === 0 ? "destination" : undefined),
                );
                landings += 1;
              }
    expect(landings).toBe(2 ** 3 * 3 * 7 * 3);
  }, 60_000);
});
