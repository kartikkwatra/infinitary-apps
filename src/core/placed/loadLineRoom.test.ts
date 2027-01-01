import { join } from "node:path";
import type { LoadDemand } from "@shared/load";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DISK_BRAKE_FLOOR_BYTES } from "./diskBrakeWindow";
import { LoadLine } from "./loadLine";
import { type ProcessReading, processesFromPs } from "./processResources";

/**
 * INF-23736's plan, part 2 ("Start now: work waits less overnight, and your MacBook takes more
 * of it"): the app moves waiting work to a computer by "its fresh room, less what its running
 * runs and earlier moves still claim". The line says that room (`LoadSnapshot.room`), so it must
 * be what the line itself would admit: any more and a moved run waits there.
 */
const GIB = 1024 ** 3;
// A 14-core, 24 GB Mac at rest: room for 10.08 processors and 13.6 GiB.
const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 0.9 },
  memory: {
    totalBytes: 24 * GIB,
    freeBytes: 16 * GIB,
    availableBytes: 16 * GIB,
    memoryPressure: "normal",
  },
};
/** What the reading leaves past the margin, and the margin: a tenth of the memory installed. */
const FREE = Math.floor(13.6 * GIB);
const MARGIN = 2.4 * GIB;
const under = (memoryPressure: "warning" | "critical"): typeof reading => ({
  ...reading,
  memory: { ...reading.memory, memoryPressure },
});
// A recorded process identity, one leader per run in these tests.
const recorded: ProcessReading = (() => {
  const row = processesFromPs("  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026")?.[0];
  if (!row) throw new Error("The recorded process identity is missing");
  return row;
})();

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

function setup(options: { ceiling?: number } = {}) {
  const rows: ProcessReading[] = [];
  const clock = { now: 0 };
  const on = { scheduler: true };
  const line = new LoadLine({
    stateFile: join(scratchDir("line-room-"), "holds.json"),
    now: () => clock.now,
    processes: async () => rows,
    groupExists: (pid) => rows.some((row) => row.pid === pid),
    scheduler: () => on.scheduler,
    ...(options.ceiling === undefined ? {} : { crewCeiling: () => options.ceiling }),
  });
  lines.push(line);
  let pid = 200;
  const claim = async (demand: LoadDemand) => {
    pid += 1;
    rows.push({ ...recorded, pid, group: pid, parent: 1 });
    return (await line.forTask(`task-${pid}`).claim({ pid, demand })).state;
  };
  const observe = (seen = reading) => line.observe(seen, rows, clock.now);
  return { line, clock, on, claim, observe };
}

describe("the room a line says it has left", () => {
  const SIZES: LoadDemand[] = [
    { cpu: 1, memoryBytes: GIB },
    { cpu: 4, memoryBytes: 2 * GIB },
    { cpu: 2, memoryBytes: 6 * GIB },
  ];
  // Bounded check: every one or two running runs of three sizes, with and without a crew
  // memory ceiling, each asked for exactly the room said and for a little more of each kind.
  const beside = SIZES.flatMap((first) => [[first], ...SIZES.map((second) => [first, second])]);
  const cases = beside.flatMap((running) =>
    [undefined, 13 * GIB].flatMap((ceiling) =>
      (["exact", "cpu", "memoryBytes"] as const).map((more) => ({ running, ceiling, more })),
    ),
  );
  it.each(cases)("is exactly what the line admits beside its running runs: %o", async (c) => {
    const f = setup({ ceiling: c.ceiling });
    f.observe();
    for (const demand of c.running) expect(await f.claim(demand)).toBe("running");
    f.observe();
    const room = f.line.snapshot().room;
    if (!room) throw new Error("The line says no room");
    const asked = {
      cpu: room.cpu + (c.more === "cpu" ? 0.01 : 0),
      memoryBytes: room.memoryBytes + (c.more === "memoryBytes" ? 1024 ** 2 : 0),
    };
    expect(await f.claim(asked)).toBe(c.more === "exact" ? "running" : "waiting");
  });

  it("leaves out what a running run declares, though its programs use far less yet", async () => {
    const f = setup();
    f.observe();
    // 13.6 GiB past the margin, and the margin's 2.4 GiB may hold what a run is not reserved.
    expect(f.line.snapshot().room?.memoryBytes).toBe(Math.floor(FREE + MARGIN));
    await f.claim({ cpu: 4, memoryBytes: 6 * GIB });
    f.observe();
    const room = f.line.snapshot().room;
    expect(room?.cpu).toBeCloseTo(14 * 0.9 * 0.8 - 4);
    // 60% of the 6 GiB is reserved. The reading already leaves out the 45,040 KiB its
    // recorded process holds.
    const reserved = Math.ceil(0.6 * 6 * GIB);
    expect(room?.memoryBytes).toBe(Math.floor(FREE - reserved + 45_040 * 1024 + MARGIN));
  });

  it("is not said while the line would start nothing for it", async () => {
    const f = setup();
    expect(f.line.snapshot().room).toBeUndefined();
    f.observe();
    expect(f.line.snapshot().room).toBeDefined();
    for (const pressure of ["warning", "critical"] as const) {
      f.observe(under(pressure));
      expect(f.line.snapshot().room, pressure).toBeUndefined();
      f.observe();
      expect(f.line.snapshot().room).toBeDefined();
    }
    // The last pass's figure must not outlive its reading.
    f.clock.now += 60_000;
    expect(f.line.snapshot().room).toBeUndefined();
    f.observe();
    f.on.scheduler = false;
    f.line.reconsider();
    expect(f.line.snapshot().room).toBeUndefined();
  });

  it("is not said while the work area's disk is low and a run is going there", async () => {
    const f = setup();
    const disk = (freeBytes: number) => ({ volumes: [{ freeBytes, work: true, tasks: [] }] });
    f.line.observeDisk(disk(DISK_BRAKE_FLOOR_BYTES - 1));
    f.observe();
    await f.claim({ cpu: 1, memoryBytes: GIB });
    f.observe();
    expect(f.line.snapshot().room).toBeUndefined();
    f.line.observeDisk(disk(DISK_BRAKE_FLOOR_BYTES));
    f.observe();
    expect(f.line.snapshot().room).toBeDefined();
  });
});
