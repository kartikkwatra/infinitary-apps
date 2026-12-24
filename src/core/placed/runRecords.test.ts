import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import type { ProcessReading } from "./processResources";

/**
 * INA-42, the captain's pick for what a heavy run reserves: "The most that
 * earlier runs of the same command used, plus a margin". Its brief adds that a
 * run going above its record raises its reservation, a running run's is never
 * shrunk to its current use, and a command with no record keeps its request.
 * 24 GiB are available of 32, so the line has 24 less 3.2 to give: 20.8.
 * INA-50's landing: a run GitHub took did not run whole here, so it must not count
 * as a whole run; one that came back and ran here does.
 */

const mib = 1024 ** 2;
const gib = 1024 ** 3;
const reading: ResourceObservation = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 16, idleFraction: 1 },
  memory: {
    totalBytes: 32 * gib,
    freeBytes: 24 * gib,
    availableBytes: 24 * gib,
    memoryPressure: "normal",
  },
};

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

function computer() {
  const dir = scratchDir("load-records-");
  const names = new Map<number, string>();
  const programs = new Map<number, { bytes: number; cpuMs: number }>();
  const table = (): ProcessReading[] =>
    [...programs].map(([pid, { bytes, cpuMs }]) => ({
      pid,
      parent: 1,
      group: pid,
      started: `linux:${pid}`,
      residentBytes: bytes,
      cpuMs,
    }));
  let now = 0;
  const open = () => {
    const line = new LoadLine({
      stateFile: join(dir, "holds.json"),
      now: () => now,
      wallClock: () => now,
      processes: async () => table(),
      groupExists: (pid) => programs.has(pid),
      stopGroup: (pid) => programs.delete(pid),
      command: async (pid) => names.get(pid),
      servers: async () => [],
    });
    lines.push(line);
    return line;
  };
  let line = open();
  let next = 100;
  const read = async () => {
    now += 2000;
    line.observe(reading, table());
    await new Promise((resolve) => setImmediate(resolve));
  };
  const claim = async (command: string, cpu: number, memoryBytes: number) => {
    const pid = next++;
    names.set(pid, command);
    programs.set(pid, { bytes: 0, cpuMs: 0 });
    await read();
    const answer = await line.forTask("task").claim({ pid, demand: { cpu, memoryBytes } });
    const run = () => line.snapshot().runs.find((each) => each.id === answer.id);
    return {
      id: answer.id ?? "",
      state: () => run()?.state,
      /** Its wrapper asks again, as a waiting one does on each cadence. */
      again: () => line.forTask("task").claim({ pid, demand: { cpu, memoryBytes } }),
      reserve: () => run()?.reserve ?? run()?.demand,
      free: () => run()?.free?.memoryBytes,
      /** One reading later: its programs hold `bytes` and have used `processors` since the last. */
      use: async (bytes: number, processors = 1) => {
        const program = programs.get(pid);
        if (!program) throw new Error("the run has ended");
        program.bytes = bytes;
        program.cpuMs += processors * 2000;
        await read();
      },
      end: async () => {
        programs.delete(pid);
        await read();
      },
    };
  };
  return {
    claim,
    /** A whole run of `command` that peaked at `bytes` on `processors`. */
    ran: async (command: string, bytes: number, processors = 1) => {
      const run = await claim(command, 4, 4 * gib);
      await run.use(bytes, processors);
      await run.end();
    },
    cancel: (id: string) => line.forTask("task").cancel(id),
    line: () => line,
    /** Once `runs` ended runs are on disk: the line saves them after it answers. */
    restart: async (runs: number) => {
      await vi.waitFor(() => {
        const saved = JSON.parse(readFileSync(join(dir, "records.json"), "utf8"));
        expect(saved[0][1]).toHaveLength(runs);
      });
      line.dispose();
      line = open();
      await read();
    },
  };
}

describe("what a run reserves from earlier runs of its command", () => {
  it("reserves the most they used plus a margin, after a restart too, and the request without a record", async () => {
    const f = await computer();
    await f.ran("build", 3 * gib, 2);
    await f.ran("build", 2 * gib, 1);
    await f.restart(2);
    // 3 GiB and a tenth of it; 2 processors and a quarter of one.
    expect((await f.claim("build", 4, 6 * gib)).reserve()).toEqual({
      cpu: 2.25,
      memoryBytes: Math.ceil(3.3 * gib),
    });
    expect((await f.claim("other", 4, 6 * gib)).reserve()).toEqual({
      cpu: 4,
      memoryBytes: 6 * gib,
    });
  });

  it("reserves more memory than a run asks for when its command used more, and never more processors", async () => {
    const f = await computer();
    await f.ran("build", 5 * gib, 9);
    await f.ran("build", 5 * gib, 9);
    expect((await f.claim("build", 4, 2 * gib)).reserve()).toEqual({
      cpu: 4,
      memoryBytes: 5.5 * gib,
    });
  });

  it("keeps the request after one run, which may have failed at once, and after cancelled ones", async () => {
    const f = await computer();
    await f.ran("build", 300 * mib);
    const stopped = await f.claim("build", 4, 4 * gib);
    await stopped.use(300 * mib);
    await f.cancel(stopped.id);
    await stopped.end();
    expect((await f.claim("build", 4, 4 * gib)).reserve()?.memoryBytes).toBe(4 * gib);
  });

  it("gives a run past its record its request back, then what it uses, and never takes any back", async () => {
    const f = await computer();
    await f.ran("build", 1 * gib);
    await f.ran("build", 1 * gib);
    const run = await f.claim("build", 4, 4 * gib);
    await run.use(100 * mib);
    expect(run.reserve()?.memoryBytes).toBe(1280 * mib);
    await run.use(1.5 * gib);
    expect(run.reserve()?.memoryBytes).toBe(4 * gib);
    await run.use(5 * gib);
    expect(run.reserve()?.memoryBytes).toBe(5.5 * gib);
    await run.use(100 * mib);
    expect(run.reserve()?.memoryBytes).toBe(5.5 * gib);
  });

  it("starts nothing more once several runs pass their records together", async () => {
    const f = await computer();
    for (let n = 0; n < 2; n++) await f.ran("build", 1 * gib);
    const runs = [];
    for (let n = 0; n < 3; n++) runs.push(await f.claim("build", 2, 7 * gib));
    // 20.8 less three reservations of 1.25, less the 5.75 one of them may still take back.
    const waits = await f.claim("other", 1, 12 * gib);
    expect(waits.state()).toBe("waiting");
    expect(Math.round((waits.free() ?? 0) / mib)).toBe(11571);
    for (const run of runs) await run.use(2 * gib);
    // The reading still says 24 available, so each run's 2 GiB is added back: 20.8 + 6 less 21.
    expect(waits.state()).toBe("waiting");
    expect(Math.round((waits.free() ?? 0) / mib)).toBe(5939);
  });

  it("records nothing for a run GitHub took, and a whole run for one that came back", async () => {
    const f = await computer();
    await f.ran("build", 1 * gib);
    // Leaves no room beside it for a 4 GiB run.
    const blocker = await f.claim("other", 1, 20 * gib);
    const away = await f.claim("build", 4, 4 * gib);
    const back = await f.claim("build", 4, 4 * gib);
    expect(f.line().handOver(away.id)).toBe(true);
    expect(f.line().handOver(back.id)).toBe(true);
    await blocker.end();
    await away.again();
    // Only its wrapper runs here while GitHub runs the tests.
    await away.use(40 * mib);
    await away.end();
    expect((await f.claim("build", 4, 4 * gib)).reserve()?.memoryBytes).toBe(4 * gib);

    f.line().takeBack(back.id);
    await back.again();
    await back.use(1 * gib);
    await back.end();
    expect((await f.claim("build", 4, 4 * gib)).reserve()?.memoryBytes).toBe(1280 * mib);
  });
});
