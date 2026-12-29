import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import type { ProcessReading } from "./processResources";

/**
 * INA-38's goal, on the line itself: a Gradle daemon outside its run's group
 * is in the run's peak and in the reservation, and one two runs share is
 * reserved once. 16 GiB are available of 24, so the line has 13.6 to give.
 */

const gib = 1024 ** 3;
const reading: ResourceObservation = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 1 },
  memory: {
    totalBytes: 24 * gib,
    freeBytes: 16 * gib,
    availableBytes: 16 * gib,
    memoryPressure: "normal",
  },
};
const row = (pid: number, parent: number, group: number, residentBytes = 0): ProcessReading => ({
  pid,
  parent,
  group,
  started: `linux:${pid}`,
  residentBytes,
});
const [A, B, WAITS, DAEMON] = [100, 200, 300, 900];
const groups = [A, B, WAITS].map((pid) => row(pid, 1, pid));

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

async function building(shared: boolean) {
  const dir = scratchDir("load-programs-");
  let rows = [...groups, row(DAEMON, A, DAEMON, 3 * gib)];
  const line = new LoadLine({
    stateFile: join(dir, "holds.json"),
    now: () => 0,
    wallClock: () => 0,
    processes: async () => rows,
    groupExists: () => true,
    servers: async () => (shared ? [{ client: B, server: DAEMON }] : []),
  });
  lines.push(line);
  const read = async (next = rows) => {
    rows = next;
    line.observe(reading, rows);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await read();
  for (const pid of [A, B]) {
    const run = await line.forTask(`run-${pid}`).claim({
      pid,
      demand: { cpu: 1, memoryBytes: 2 * gib },
    });
    expect(run.state).toBe("running");
    await read();
  }
  // It waits for processors and asks almost no memory, so the room it is shown is the line's.
  // Closing the line in afterEach can refuse this claim while it waits on its save, after the case ended.
  void line
    .forTask("waits")
    .claim({ pid: WAITS, demand: { cpu: 11, memoryBytes: gib / 2 } })
    .catch(() => undefined);
  await read();
  await read();
  return {
    read,
    /** What the line has left for the run that waits, in GiB. */
    free: () =>
      Math.round(
        ((line.snapshot().runs.find((run) => run.taskId === "waits")?.free?.memoryBytes ?? 0) /
          gib) *
          10,
      ) / 10,
    peaks: async () =>
      (await readLoadJournal(dir))
        .filter((entry) => entry.event === "release")
        .map((entry) => [entry.taskId, (entry.peakBytes ?? 0) / gib]),
  };
}

describe("the line with a daemon outside its runs' groups", () => {
  it("reserves a daemon two runs share once, and puts it in both peaks", async () => {
    const f = await building(true);
    // 13.6 less the second run's reserved 1.2 and the 0.3 margin over the first's 3, past its declared 2.
    expect(f.free()).toBe(12.1);
    await f.read([row(WAITS, 1, WAITS), row(DAEMON, 1, DAEMON, 3 * gib)]);
    expect(await f.peaks()).toEqual([
      [`run-${A}`, 3],
      [`run-${B}`, 3],
    ]);
  });

  it("never credits another run with a daemon left behind when its runs end", async () => {
    const f = await building(false);
    await f.read([row(B, 1, B), row(WAITS, 1, WAITS), row(DAEMON, 1, DAEMON, 3 * gib)]);
    expect(await f.peaks()).toEqual([[`run-${A}`, 3]]);
    expect(f.free()).toBe(12.4);
  });
});
