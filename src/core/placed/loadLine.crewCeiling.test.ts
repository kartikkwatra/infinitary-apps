import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewCeiling } from "../crewGroups";
import { LoadLine } from "./loadLine";
import { MEMORY_RESERVED_SHARE } from "./loadReserve";
import { type ProcessReading, processesFromPs } from "./processResources";

// #480, INF-11789's plan, part 2 (the captain's "Hold them at a ceiling"): on
// Linux, where every task program runs under the crew's memory ceiling, the
// heavy-run line never admits past what they can hold together before the
// kernel slows them. A run let in up to the ceiling, past that point, once
// stalled every task on an 8 GiB computer.
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
// A 16 GiB Linux laptop with nothing else running: every processor idle and
// all memory free, so only the crew's limit can hold a run back.
const TOTAL = 16 * GIB;
const MOST = crewCeiling(TOTAL).highBytes;
const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "0b6f3c1e-7d24-4a85-9e13-5c2a8f4d6b90",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 8, idleFraction: 1 },
  memory: { totalBytes: TOTAL, freeBytes: TOTAL, availableBytes: TOTAL, memoryPressure: "normal" },
};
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

function setup(groups: "on" | "off" = "on") {
  const rows: ProcessReading[] = [];
  const line = new LoadLine({
    stateFile: join(scratchDir("crew-ceiling-line-"), "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: (pid) => rows.some((row) => row.pid === pid),
    crewCeiling: () => (groups === "on" ? MOST : undefined),
  });
  lines.push(line);
  let next = 200;
  const claim = async (memoryBytes: number) => {
    const pid = next++;
    rows.push({ ...recorded, pid, group: pid, parent: 1 });
    return line.forTask(`task-${pid}`).claim({ pid, demand: { cpu: 1, memoryBytes } });
  };
  const end = (pid: number) => {
    rows.splice(
      rows.findIndex((row) => row.pid === pid),
      1,
    );
  };
  const observe = () => line.observe(reading, rows);
  return { line, rows, claim, end, observe };
}

describe("the line under the crew's memory ceiling", () => {
  it("refuses a run that declares more than the crew holds before it is slowed, naming it", async () => {
    const { claim, observe } = setup();
    observe();
    // 90% of the 12.8 GiB that 16 GiB less its 20% reserve leaves.
    expect(MOST).toBe(12_369_505_812);
    await expect(claim(MOST + MIB)).rejects.toThrow(
      "Declare at most 11796 MiB, the most every task's programs together can hold here before the system slows them or refuses them memory; nothing started.",
    );
    expect((await claim(MOST)).state).toBe("running");
  });

  it("warns a large ask against the crew's limit, the most it could ever declare here", async () => {
    const { claim, observe } = setup();
    observe();
    expect((await claim(8 * GIB)).state).toBe("running");
    expect(await claim(8 * GIB)).toMatchObject({
      state: "waiting",
      large: { memoryBytes: 12_369_505_812 },
    });
  });

  it("holds a second run that fits the free memory but not the room left under the limit", async () => {
    const { claim, observe } = setup();
    observe();
    expect((await claim(8 * GIB)).state).toBe("running");
    // 8 GiB of free memory is left past what the first may take back, room for this run's
    // 3.6. Under the crew's limit, 4.8 reserved, 3.6 more and 3.2 kept do not fit.
    expect(await claim(6 * GIB)).toMatchObject({ state: "waiting", reason: "capacity" });
    expect((await claim(4 * GIB)).state).toBe("running");
  });

  it("keeps installed memory less the margin where the groups are off", async () => {
    const { claim, observe } = setup("off");
    observe();
    expect((await claim(MOST + MIB)).state).toBe("running");
  });

  // Formal verification, bounded check: every sequence of four steps, each a
  // claim of one of four sizes or the end of the oldest running run, run on the
  // real line. The rule: what the running runs reserve, with the most any one of
  // them may take back, never adds up past the crew's limit.
  it("never holds running runs one of which cannot take its request back under the limit", async () => {
    const sizes = [1 * GIB, 4 * GIB, 9 * GIB, MOST];
    const steps = [...sizes.map((size) => ({ claim: size })), { end: true as const }];
    let cases = 0;
    const walk = async (prefix: (typeof steps)[number][]): Promise<void> => {
      if (prefix.length === 4) {
        cases += 1;
        const { line, claim, end, observe } = setup();
        observe();
        const started: number[] = [];
        for (const step of prefix) {
          if ("claim" in step) {
            const pid = 200 + started.length;
            started.push(pid);
            await claim(step.claim);
          } else {
            const oldest = line.snapshot().runs.find((run) => run.state === "running");
            const leader = oldest && line.forTask(oldest.taskId).groups()[0]?.pid;
            if (leader !== undefined) end(leader);
          }
          observe();
          const running = line.snapshot().runs.filter((run) => run.state === "running");
          const asked = running.map((run) => run.demand.memoryBytes);
          const reserved = asked.map((bytes) => Math.ceil(bytes * MEMORY_RESERVED_SHARE));
          const back = Math.max(0, ...asked.map((bytes, at) => bytes - (reserved[at] ?? bytes)));
          const held = reserved.reduce((sum, bytes) => sum + bytes, back);
          expect(held, JSON.stringify(prefix)).toBeLessThanOrEqual(MOST);
        }
        line.dispose();
        return;
      }
      for (const step of steps) await walk([...prefix, step]);
    };
    await walk([]);
    expect(cases).toBe(5 ** 4);
  });
});
