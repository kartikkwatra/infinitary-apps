import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewCeiling } from "../crewGroups";
import { LoadLine } from "./loadLine";
import type { ProcessReading } from "./processResources";
import { readServiceRoom, SERVICES_FILE } from "./serviceRoom";

/**
 * A computer names services that run outside every task, such as a self-hosted
 * CI runner, with the memory one of their jobs needs. While a service runs a
 * job, every admission rule holds back that figure less what its group already
 * uses; an idle runner holds nothing, and no started run is stopped.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const UNIT = "bayescal-checks.service";
const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

/** The files the kernel keeps for a runner's user service, as GitHub's runner fills its group. */
function runner(dir: string) {
  const manager = join(dir, "user@1000.service");
  const group = join(manager, "app.slice", UNIT);
  const proc = join(dir, "proc");
  const file = join(dir, SERVICES_FILE);
  mkdirSync(group, { recursive: true });
  writeFileSync(file, JSON.stringify({ services: [{ unit: UNIT, memoryMiB: 5000 }] }));
  const set = (job: boolean, usedBytes: number, cacheBytes = 0) => {
    const programs = ["runsvc.sh", "Runner.Listener", ...(job ? ["Runner.Worker", "java"] : [])];
    programs.forEach((comm, at) => {
      mkdirSync(join(proc, `${at + 500}`), { recursive: true });
      writeFileSync(join(proc, `${at + 500}`, "comm"), `${comm}\n`);
    });
    writeFileSync(join(group, "cgroup.procs"), programs.map((_, at) => `${at + 500}\n`).join(""));
    writeFileSync(join(group, "memory.current"), `${usedBytes + cacheBytes}\n`);
    writeFileSync(
      join(group, "memory.stat"),
      `anon ${usedBytes}\nfile ${cacheBytes}\ninactive_file ${cacheBytes}\nactive_file 0\n`,
    );
  };
  set(false, 0);
  return { file, group, set, read: () => readServiceRoom(file, { manager, proc }) };
}

function computer(options: { total: number; ceiling?: number; named?: boolean }) {
  const dir = scratchDir("load-services-");
  const service = runner(dir);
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
    stateFile: join(dir, "line", "holds.json"),
    now: () => now,
    wallClock: () => now,
    processes: async () => table(),
    groupExists: (pid) => programs.has(pid),
    crewCeiling: () => options.ceiling,
    servers: async () => [],
    ...(options.named === false ? {} : { services: service.read }),
  });
  lines.push(line);
  let available = options.total;
  let idle = 1;
  let sequence = 0;
  const read = async (next: { available?: number; idle?: number } = {}) => {
    available = next.available ?? available;
    idle = next.idle ?? idle;
    now += 2000;
    const reading: ResourceObservation = {
      epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      sequence: ++sequence,
      status: "sampled",
      sampleMs: 2000,
      cpu: { logicalCpus: 16, idleFraction: idle },
      memory: {
        totalBytes: options.total,
        freeBytes: available,
        availableBytes: available,
        memoryPressure: "normal",
      },
    };
    await line.sample(reading, table());
  };
  let next = 100;
  const claim = async (memoryBytes: number, cpu = 1) => {
    const pid = next++;
    programs.set(pid, 0);
    await read();
    const answer = await line.forTask(`task-${pid}`).claim({ pid, demand: { cpu, memoryBytes } });
    const run = () => line.snapshot().runs.find((each) => each.id === answer.id);
    return { state: () => run()?.state, free: () => run()?.free?.memoryBytes };
  };
  return { dir, line, read, claim, service };
}

describe("reading a named service", () => {
  it("holds a job's figure less what the group uses without its file cache", async () => {
    const { set, read } = runner(scratchDir("service-room-"));
    // The BayesCal runner's group during a job.
    set(true, 1_224_138_752, 102_182_912);
    expect(await read()).toEqual({
      heldBytes: 5000 * MIB - 1_224_138_752,
      usedBytes: 1_224_138_752,
    });
  });

  it("holds nothing while the runner is idle, stopped or past its figure", async () => {
    const { set, read, group } = runner(scratchDir("service-room-"));
    set(false, 300 * MIB);
    expect(await read()).toEqual({ heldBytes: 0, usedBytes: 300 * MIB });
    set(true, 6000 * MIB);
    expect((await read()).heldBytes).toBe(0);
    rmSync(group, { recursive: true });
    expect(await read()).toEqual({ heldBytes: 0, usedBytes: 0 });
  });

  it("holds nothing where no service is named or the file is not the list", async () => {
    const { set, read, file } = runner(scratchDir("service-room-"));
    set(true, 0);
    writeFileSync(file, JSON.stringify({ services: [{ unit: UNIT }] }));
    expect((await read()).heldBytes).toBe(0);
    rmSync(file);
    expect((await read()).heldBytes).toBe(0);
  });

  it("is read from the file beside the line's holds", async () => {
    const f = computer({ total: 20 * GIB, named: false });
    mkdirSync(join(f.dir, "line"), { recursive: true });
    // No such unit on any computer: the file is read and holds nothing.
    writeFileSync(
      join(f.dir, "line", SERVICES_FILE),
      JSON.stringify({ services: [{ unit: "no-such-runner.service", memoryMiB: 5000 }] }),
    );
    expect((await f.claim(17 * GIB)).state()).toBe("running");
  });
});

// 20 GiB keeps 2 GiB back.
describe("room held for a running job", () => {
  it("comes off the room beside a running run until the job ends", async () => {
    const f = computer({ total: 20 * GIB });
    const going = await f.claim(10 * GIB);
    f.service.set(true, GIB);
    // 18 less 6 set aside leaves 12; the job may still take 5000 MiB less 1 GiB.
    const waits = await f.claim(14 * GIB);
    expect(waits.state()).toBe("waiting");
    expect(waits.free()).toBeLessThan(12 * GIB - 3 * GIB);
    // A job starting never stops the run already started.
    expect(going.state()).toBe("running");
    f.service.set(false, 0);
    await f.read();
    expect(waits.state()).toBe("running");
  });

  it("keeps a first run waiting that needs more than installed memory less the room", async () => {
    const f = computer({ total: 20 * GIB });
    f.service.set(true, 0);
    // Under the 18 a lone run may declare, over 18 less 5000 MiB: it waits, not refused.
    const run = await f.claim(15 * GIB);
    expect(run.state()).toBe("waiting");
    f.service.set(false, 0);
    await f.read();
    expect(run.state()).toBe("running");
  });

  it("makes a first run wait for free memory too while a job runs, and only then", async () => {
    // hdabba's reading before the 16:13:44 UTC admission of 28 December 2026:
    // 15888 MiB installed, about 2240 MiB free above the margin, 4700 MiB declared.
    const total = 15888 * MIB;
    const f = computer({ total, ceiling: crewCeiling(total).ceilingBytes });
    const available = (2240 + 1589) * MIB;
    await f.read({ available });
    f.service.set(true, 1200 * MIB);
    const run = await f.claim(4700 * MIB, 4);
    expect(run.state()).toBe("waiting");
    f.service.set(false, 1200 * MIB);
    await f.read();
    expect(run.state()).toBe("running");
  });

  it("starts that first run with little free memory beside an idle runner", async () => {
    const f = computer({ total: 15888 * MIB });
    await f.read({ available: 3829 * MIB });
    expect((await f.claim(4700 * MIB, 4)).state()).toBe("running");
  });

  it("starts a first run whose memory is free with no idle processor", async () => {
    const f = computer({ total: 20 * GIB });
    f.service.set(true, GIB);
    await f.read({ idle: 0 });
    expect((await f.claim(4 * GIB, 4)).state()).toBe("running");
  });

  it("does not hand a job's growth back to running runs as their own", async () => {
    const f = computer({ total: 20 * GIB });
    await f.claim(10 * GIB);
    // The job takes 4 GiB after the run started; the reading falls by the same.
    f.service.set(true, 4 * GIB);
    await f.read({ available: 16 * GIB });
    const waits = await f.claim(14 * GIB);
    // 16 free less 2 kept, 6 set aside and the 904 MiB the job may still take, less
    // what one run may take back past the margin (5.6 of 14 less 2).
    expect((waits.free() ?? 0) / GIB).toBeCloseTo(14 - 6 - 904 / 1024 - 14 * 0.4 + 2, 6);
  });

  it("journals what it held beside the run it blocked", async () => {
    const f = computer({ total: 20 * GIB });
    f.service.set(true, 0);
    await f.claim(15 * GIB);
    const entries = await readLoadJournal(join(f.dir, "line"));
    expect(entries.find((entry) => entry.event === "blocked")?.serviceBytes).toBe(5000 * MIB);
  });
});

/**
 * Bounded check: every combination below on the real line. While a job runs, a
 * run starts only where its 60% fits in the free memory less what the job may
 * still take; while none runs, the line decides as one with no service named.
 */
it("never starts a run into the room a running job may still take", async () => {
  const total = 20 * GIB;
  const margin = 2 * GIB;
  const wrong: string[] = [];
  let cases = 0;
  for (const going of [0, 4])
    for (const job of [false, true])
      for (const used of [0, 2, 6])
        for (const free of [2, 5, 8, 11, 14, 20])
          for (const declared of [1, 4, 8, 13, 15, 18]) {
            const starts = async (named: boolean) => {
              const f = computer({ total, named });
              // The reading is set before the running run starts, so no later growth is
              // taken for that run's own memory.
              await f.read({ available: free * GIB });
              if (going) await f.claim(going * GIB);
              f.service.set(job, used * GIB);
              const run = await f.claim(declared * GIB);
              const state = run.state();
              f.line.dispose();
              lines.length = 0;
              return state === "running";
            };
            const name = `going ${going}, job ${job}, used ${used}, free ${free}, run ${declared}`;
            const started = await starts(true);
            const mayTake = job ? Math.max(0, 5000 * MIB - used * GIB) : 0;
            const setAside = (going + declared) * GIB * 0.6;
            if (mayTake && started && setAside + mayTake > free * GIB - margin)
              wrong.push(`${name}: started into the job's room`);
            if (!mayTake && started !== (await starts(false)))
              wrong.push(`${name}: differs from a line with no service`);
            cases++;
          }
  expect(cases).toBe(432);
  expect(wrong).toEqual([]);
}, 60_000);
