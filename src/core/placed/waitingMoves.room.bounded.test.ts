import { join } from "node:path";
import type { LoadDemand } from "@shared/load";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import { type ProcessReading, processesFromPs } from "./processResources";
import { ALL, GIB, MINUTE, OTHER, ROOM, waitingWorld, worldRecord } from "./waitingMovesTestKit";

/**
 * INF-23736's plan, part 2 (the captain's "Build part 2 with a careful review"): "Check that
 * moves and runs together never pass a computer's room."
 *
 * Bounded check: every sequence of 5 events on the real sweep and the real heavy-run line of the
 * other computer. An event is a run of one of two sizes claimed there by a task of its own, the
 * oldest run going there ending, the oldest move on its way reaching the end of its turn, or the
 * oldest run whose task landed claiming there. After each event the sweep looks at both lines, with
 * three tasks due to move. The programs use nothing yet, the state in which only the declarations
 * tell that the room is taken. The line reserves 60% of what each run declares and keeps the rest
 * of the largest one free, in its margin first, so together they take that much of the room.
 */
const NOW = Date.parse("2026-12-22T10:00:00Z");
const EVENTS = ["small", "large", "ends", "lands", "joins"] as const;
type Event = (typeof EVENTS)[number];
const LENGTH = 5;
const SMALL: LoadDemand = { cpu: 2, memoryBytes: 3 * GIB };
const LARGE: LoadDemand = { cpu: 4, memoryBytes: 8 * GIB };
const DUE: readonly LoadDemand[] = [
  { cpu: 4, memoryBytes: 4 * GIB },
  { cpu: 2, memoryBytes: 6 * GIB },
  { cpu: 3, memoryBytes: 3 * GIB },
];

const observation: Extract<ResourceObservation, { status: "sampled" }> = ROOM.observation;
// A recorded process identity, holding no memory yet: the reading's use belongs to no run.
const recorded: ProcessReading = (() => {
  const row = processesFromPs("  118 1 118 1:17.87 0 Tue Oct 27 11:03:36 2026")?.[0];
  if (!row) throw new Error("The recorded process identity is missing");
  return row;
})();

const lines: LoadLine[] = [];
beforeEach(() => {
  // The line's own two-second pass would read at moments the sequence does not choose.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
  vi.useRealTimers();
});

const add = (all: readonly LoadDemand[]): LoadDemand => ({
  cpu: all.reduce((sum, one) => sum + one.cpu, 0),
  memoryBytes: all.reduce((sum, one) => sum + one.memoryBytes, 0),
});
/** The reading's own margin: a tenth of 24 GiB. */
const MARGIN = 2.4 * GIB;
const fits = (all: readonly LoadDemand[]) => {
  const sum = add(all);
  const rest = Math.max(0, ...all.map((one) => one.memoryBytes * 0.4)) - MARGIN;
  return (
    sum.cpu <= ALL.cpu + 1e-9 && sum.memoryBytes * 0.6 + Math.max(0, rest) <= ALL.memoryBytes + 1
  );
};

function sequences(length: number): Event[][] {
  if (length === 0) return [[]];
  return sequences(length - 1).flatMap((rest) => EVENTS.map((event) => [...rest, event]));
}

let plays = 0;
async function play(
  events: readonly Event[],
  record: ReturnType<typeof worldRecord>,
  folder: string,
) {
  const name = `play-${plays++}`;
  const rows: ProcessReading[] = [];
  const line = new LoadLine({
    stateFile: join(folder, `${name}.json`),
    now: () => record.clock.now,
    processes: async () => rows,
    groupExists: (pid) => rows.some((row) => row.pid === pid),
    scheduler: () => true,
  });
  lines.push(line);
  const due = DUE.map((demand, index) => ({ taskId: `${name}-${index}`, demand }));
  const w = waitingWorld({
    start: NOW,
    record,
    otherLine: () => line.snapshot(),
    // The shared record holds every play's tasks; reading them all at each look takes minutes.
    overrides: { active: () => due.flatMap(({ taskId }) => record.tasks.get(taskId) ?? []) },
  });
  let pid = 200;
  const claim = async (taskId: string, demand: LoadDemand) => {
    pid += 1;
    rows.push({ ...recorded, pid, group: pid, parent: 1 });
    await line.forTask(taskId).claim({ pid, demand });
  };
  const running = () => line.snapshot().runs.filter((run) => run.state === "running");
  for (const each of due) w.waits({ ...each, joined: NOW - 45 * MINUTE });
  const demandOf = (taskId: string) =>
    due.find((each) => each.taskId === taskId)?.demand ?? { cpu: 0, memoryBytes: 0 };
  const onWay = () => w.asked.filter((move) => w.tasks.get(move.taskId)?.shape?.computer_move);
  const landed: string[] = [];
  /** What the runs going there and the tasks sent there without a run yet declare together. */
  const together = () => [
    ...running().map((run) => run.demand),
    ...[...onWay().map((move) => move.taskId), ...landed].map(demandOf),
  ];
  const outcome = { beside: 0, refused: 0 };
  const seen: string[] = [];
  const look = async () => {
    line.observe(observation, rows, w.clock.now);
    const before = w.asked.length;
    const busy = running().length > 0;
    await w.look();
    if (w.asked.length === before) return;
    expect(fits(together()), `${seen}: asked past the room`).toBe(true);
    if (busy) outcome.beside += 1;
  };

  await look();
  for (const event of events) {
    seen.push(event);
    w.clock.now += MINUTE;
    if (event === "small" || event === "large")
      await claim(`${name}-own-${seen.length}`, event === "small" ? SMALL : LARGE);
    else if (event === "ends") {
      const [oldest] = running();
      const leader = oldest && line.forTask(oldest.taskId).groups()[0]?.pid;
      if (leader !== undefined)
        rows.splice(
          rows.findIndex((row) => row.pid === leader),
          1,
        );
    } else if (event === "lands") {
      const [move] = onWay();
      const task = move && w.tasks.get(move.taskId);
      if (move && task) {
        line.observe(observation, rows, w.clock.now);
        const answer = await w.sweep.landing(task, { to: OTHER, waited: move.minutes });
        if (answer === undefined) {
          expect(fits(together()), `${seen}: landed past the room`).toBe(true);
          w.lands(move.taskId);
          landed.push(move.taskId);
        } else {
          outcome.refused += 1;
          w.tasks.placement.setComputerMove(move.taskId, null);
        }
      }
    } else {
      const next = landed.shift();
      if (next) await claim(next, demandOf(next));
    }
    await look();
    expect(fits(running().map((run) => run.demand)), `${seen}: runs past the room`).toBe(true);
  }
  line.dispose();
  await line.written();
  return outcome;
}

describe("moves and runs on one computer", () => {
  it("never declare more together than its room when a move is asked or lands, in every sequence of 5 events", async () => {
    const record = worldRecord();
    const folder = scratchDir("moves-room-");
    const all = sequences(LENGTH);
    expect(all).toHaveLength(EVENTS.length ** LENGTH);
    let beside = 0;
    let refused = 0;
    for (const events of all) {
      const outcome = await play(events, record, folder);
      beside += outcome.beside;
      refused += outcome.refused;
      lines.length = 0;
    }
    // Both sides of the rule came up: moves asked beside a running run, and landings with no room left.
    expect(beside).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  }, 120_000);
});
