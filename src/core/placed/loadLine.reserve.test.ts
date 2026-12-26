import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewCeiling } from "../crewGroups";
import { LoadLine } from "./loadLine";
import type { ProcessReading } from "./processResources";

/**
 * The captain's approved plan for the load line: every run reserves 60% of the
 * memory it declares and all of its processors, nothing is learned from earlier
 * runs, the 10% kept free also covers the one run that may need its other 40%,
 * and the crew's memory ceiling still keeps that 40% whole.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const PROCESSORS = 16;
const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

function computer(options: { total: number; ceiling?: number; dir?: string }) {
  const dir = options.dir ?? scratchDir("load-reserve-");
  const programs = new Map<number, number>();
  const table = (): ProcessReading[] =>
    [...programs].map(([pid, bytes]) => ({
      pid,
      parent: 1,
      group: pid,
      started: `linux:${pid}`,
      residentBytes: bytes,
      cpuMs: 0,
    }));
  let now = 0;
  const line = new LoadLine({
    stateFile: join(dir, "holds.json"),
    now: () => now,
    wallClock: () => now,
    processes: async () => table(),
    groupExists: (pid) => programs.has(pid),
    crewCeiling: () => options.ceiling,
    servers: async () => [],
  });
  lines.push(line);
  let available = options.total;
  let idle = 1;
  let sequence = 0;
  const read = (next: { available?: number; idle?: number } = {}) => {
    available = next.available ?? available;
    idle = next.idle ?? idle;
    now += 2000;
    const reading: ResourceObservation = {
      epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      sequence: ++sequence,
      status: "sampled",
      sampleMs: 2000,
      cpu: { logicalCpus: PROCESSORS, idleFraction: idle },
      memory: {
        totalBytes: options.total,
        freeBytes: available,
        availableBytes: available,
        memoryPressure: "normal",
      },
    };
    line.observe(reading, table());
  };
  let next = 100;
  const claim = async (task: string, cpu: number, memoryBytes: number) => {
    const pid = next++;
    programs.set(pid, 0);
    read();
    const answer = await line.forTask(task).claim({ pid, demand: { cpu, memoryBytes } });
    const run = () => line.snapshot().runs.find((each) => each.id === answer.id);
    return {
      state: () => run()?.state,
      reserve: () => run()?.reserve ?? run()?.demand,
      free: () => run()?.free?.memoryBytes,
      /** Its programs hold `bytes` from the next reading on. */
      use: (bytes: number) => {
        programs.set(pid, bytes);
        read();
      },
    };
  };
  return { dir, line, read, claim };
}

describe("what a run reserves", () => {
  // A journaled moment of a 32 GB computer: three runs going, five waiting, 17.2 GB
  // available. Figures are the runs' declarations and resident memory.
  it("starts the first of five waiting runs where 60% of each leaves room for it", async () => {
    const GB = 1e9;
    const total = 32_433_610_752;
    const f = computer({ total, ceiling: crewCeiling(total).ceilingBytes });
    // What the runs do not hold was in use before they started (7.88 GB is theirs), so none
    // of it counts as memory a run took outside its own programs.
    f.read({ available: (17.2 + 7.88) * GB });
    const going = [];
    for (const [declared, resident] of [
      [6.29, 1.7],
      [5.24, 3.0],
      [5.77, 3.18],
    ] as const) {
      const run = await f.claim(`going-${declared}`, 1, declared * GB);
      going.push({ run, resident: resident * GB });
    }
    for (const { run, resident } of going) run.use(resident);
    // 5.66 processors to give beside the three starts no whole interval has covered yet.
    f.read({ available: 17.2 * GB, idle: (5.66 + 3) / 0.8 / PROCESSORS });
    const waiting = [];
    for (const [name, cpu, declared] of [
      ["first", 4, 5.77],
      ["second", 4, 5.23],
      ["third", 4, 5.77],
      ["fourth", 4, 5.77],
      ["fifth", 2, 2.1],
    ] as const)
      waiting.push(await f.claim(name, cpu, declared * GB));
    expect(waiting.map((run) => run.state())).toEqual([
      "running",
      "waiting",
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(waiting[0]?.reserve()).toEqual({ cpu: 4, memoryBytes: 3_462_000_000 });
  });

  it("gives a run past 60% its whole request, then what it uses, and never takes any back", async () => {
    const f = computer({ total: 32 * GIB });
    const run = await f.claim("a", 4, 5 * GIB);
    expect(run.reserve()).toEqual({ cpu: 4, memoryBytes: 3 * GIB });
    run.use(3 * GIB);
    expect(run.reserve()?.memoryBytes).toBe(3 * GIB);
    run.use(3 * GIB + MIB);
    expect(run.reserve()?.memoryBytes).toBe(5 * GIB);
    run.use(6 * GIB);
    expect(run.reserve()?.memoryBytes).toBe(Math.ceil(6.6 * GIB));
    run.use(100 * MIB);
    expect(run.reserve()?.memoryBytes).toBe(Math.ceil(6.6 * GIB));
  });
});

// 32 GiB keeps 3.2 GiB back, so with all of it available the line has 28.8 to give.
describe("the room left for one run to take its request back", () => {
  // The waiting run asks for more processors than are left and almost no memory, so the
  // room it is shown is the one the running runs' requests leave.
  const waitingBeside = async (declared: number, ceiling?: number, available = 32 * GIB) => {
    const f = computer({ total: 32 * GIB, ...(ceiling ? { ceiling } : {}) });
    // Memory in use before the start: a later fall would be credited to the running run.
    f.read({ available });
    const going = await f.claim("going", 1, declared);
    const waits = await f.claim("waits", 12, GIB);
    expect(going.state()).toBe("running");
    expect(waits.state()).toBe("waiting");
    return { going, waits };
  };

  it("takes nothing from free memory while the margin covers it", async () => {
    // 3 GiB reserved of 5: the 2 GiB it may take back fit in the margin.
    const { waits } = await waitingBeside(5 * GIB, undefined, 24 * GIB);
    expect(waits.free()).toBe(Math.floor(20.8 * GIB) - 3 * GIB);
  });

  it("takes from free memory only what is above the margin", async () => {
    // 12 GiB reserved of 20: 8 to take back, 4.8 of it past the 3.2 margin.
    const { waits } = await waitingBeside(20 * GIB, undefined, 24 * GIB);
    expect((waits.free() ?? 0) / GIB).toBeCloseTo(20.8 - 12 - 4.8, 6);
  });

  it("takes all of it from the room under the crew's ceiling", async () => {
    // 25.6 GiB of ceiling less 12 reserved, less the whole 8.
    const { waits } = await waitingBeside(20 * GIB, crewCeiling(32 * GIB).ceilingBytes);
    expect((waits.free() ?? 0) / GIB).toBeCloseTo(25.6 - 12 - 8, 6);
  });

  it("counts each whole request once several runs pass their reservations together", async () => {
    const f = computer({ total: 32 * GIB });
    f.read({ available: 24 * GIB });
    const going = [];
    for (let n = 0; n < 3; n++) going.push(await f.claim(`going-${n}`, 2, 7 * GIB));
    const waits = await f.claim("waits", 12, GIB);
    // 20.8 less three reservations of 4.2; the 2.8 one may take back fits in the margin.
    expect((waits.free() ?? 0) / GIB).toBeCloseTo(20.8 - 12.6, 6);
    for (const run of going) run.use(5 * GIB);
    // Each counts 7 now; the reading still says 24, so each one's 5 in use is added back.
    expect((waits.free() ?? 0) / GIB).toBeCloseTo(20.8 - 3 * 2, 6);
  });
});

// The learning from earlier runs is removed, and its saved file with it.
it("deletes the figures an older app saved of each command's use", async () => {
  const dir = scratchDir("load-reserve-old-");
  const file = join(dir, "records.json");
  writeFileSync(file, JSON.stringify([["ab".repeat(32), [{ cpu: 1, memoryBytes: GIB }]]]));
  expect(readFileSync(file, "utf8")).toContain("memoryBytes");
  computer({ total: 32 * GIB, dir });
  await expect.poll(() => existsSync(file)).toBe(false);
});
