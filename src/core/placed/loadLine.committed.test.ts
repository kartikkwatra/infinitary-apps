import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import type { ProcessReading } from "./processResources";

// Outside request #3556: on Windows the line counted the memory a run touches while the memory
// ceiling refuses by what it commits, so two runs started together and one was refused halfway.
// Fixture: the reproduction on a Windows Server 2025 PC with 16,378 MiB installed. Its program
// commits 7,808 MiB in all and touches little of it: its run peaked at 7,836 MiB committed with
// 437 MiB resident, and the run refused beside it at 5,206 MiB with 288 MiB. The ceiling is the
// one its watch set from the PC's exact memory, which that figure rounds.
const MIB = 1024 ** 2;
const TOTAL = 16_378 * MIB;
const CEILING = 13_739_488_051;
const TOO_LITTLE = 640 * MIB;
const HONEST = 8_128 * MIB;
const WHOLE = { residentBytes: 437 * MIB, committedBytes: 7_836 * MIB };
const REFUSED = { residentBytes: 288 * MIB, committedBytes: 5_206 * MIB };
type Size = Pick<ProcessReading, "residentBytes" | "committedBytes">;
const JUST_STARTED: Size = { residentBytes: 5 * MIB, committedBytes: 9 * MIB };

const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "0b6f3c1e-7d24-4a85-9e13-5c2a8f4d6b90",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 4, idleFraction: 1 },
  memory: {
    totalBytes: TOTAL,
    freeBytes: TOTAL - 2_100 * MIB,
    availableBytes: TOTAL - 2_100 * MIB,
    memoryPressure: "normal",
  },
};

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

function setup() {
  const dir = scratchDir("committed-line-");
  const rows: ProcessReading[] = [];
  const line = new LoadLine({
    stateFile: join(dir, "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: (pid) => rows.some((row) => row.group === pid),
    crewCeiling: () => CEILING,
  });
  lines.push(line);
  let next = 7_200;
  const claim = async (memoryBytes: number) => {
    const pid = next;
    next += 4;
    rows.push({ pid, group: pid, parent: 1, started: `win:${pid}`, ...JUST_STARTED });
    const task = line.forTask(`task-${pid}`);
    return { pid, ...(await task.claim({ pid, demand: { cpu: 0.4, memoryBytes } })) };
  };
  return {
    line,
    claim,
    journal: () => readLoadJournal(dir),
    observe: () => line.observe(reading, rows),
    grow: (pid: number, size: Size) => {
      const row = rows.find((each) => each.pid === pid);
      if (row) Object.assign(row, size);
    },
    /** The run's program ends; with `helper`, a process it started runs on in its group. */
    end: (pid: number, helper?: Size) => {
      const at = rows.findIndex((row) => row.pid === pid);
      const [gone] = rows.splice(at, 1);
      if (gone && helper)
        rows.push({ ...gone, pid: pid + 1, started: `win:${pid + 1}`, ...helper });
    },
    state: (pid: number) => line.snapshot().runs.find((run) => run.taskId === `task-${pid}`)?.state,
  };
}

describe("the line on a Windows PC, whose ceiling counts committed memory (#3556)", () => {
  // The table's last row: 640 MiB beside 8,128 MiB. Before, the honest run started and was refused.
  it("holds a run that declares its whole need until a run that declared too little ends", async () => {
    const f = setup();
    f.observe();
    const first = await f.claim(TOO_LITTLE);
    expect(first.state).toBe("running");
    f.grow(first.pid, WHOLE);
    f.observe();
    const second = await f.claim(HONEST);
    expect(second).toMatchObject({ state: "waiting", reason: "capacity" });
    f.end(first.pid);
    f.observe();
    expect(f.state(second.pid)).toBe("running");
  });

  // The table's first row: 640 MiB beside 640 MiB. The second still starts, since what it declares
  // fits, and Windows still refuses it; its end gives the figure to declare, which then waits.
  it("still starts a run that declares too little, and its end gives what it had committed", async () => {
    const f = setup();
    f.observe();
    const first = await f.claim(TOO_LITTLE);
    f.grow(first.pid, WHOLE);
    f.observe();
    const second = await f.claim(TOO_LITTLE);
    expect(second.state).toBe("running");
    f.grow(second.pid, REFUSED);
    f.observe();
    f.end(second.pid);
    f.observe();
    const release = (await f.journal()).find((entry) => entry.event === "release");
    expect(release).toMatchObject({ peakBytes: 5_206 * MIB, peakCommitted: true, readings: 1 });
    // 5,266 MiB are left beside the first run, so what the refused run had committed plus a
    // little would start again: only the whole need waits.
    expect((await f.claim(HONEST)).state).toBe("waiting");
  });

  it("counts resident memory, not committed, against the free memory", async () => {
    const f = setup();
    f.observe();
    const first = await f.claim(TOO_LITTLE);
    f.grow(first.pid, WHOLE);
    f.observe();
    // 5,266 MiB are left under the ceiling, and the PC has far more free: were the 7,836 MiB
    // taken off the free reading too, which still shows them free, this run would wait.
    expect((await f.claim(5_260 * MIB)).state).toBe("running");
  });

  // Formal verification, bounded check. The rule: whenever the line starts a run beside others
  // running, the larger of what each running run is reserved and had committed at the newest
  // reading, what an ended run's processes still hold committed, and the most any one run may
  // still take back of its request together stay within the ceiling. A run is reserved 60% of
  // what it declares, and all of it once its resident memory passes that. Every sequence of four of these steps, on the real line.
  it("never starts a run beside others past what is left of the ceiling", async () => {
    type Step = { claim: number } | "grow newest" | "leave helper" | "end oldest";
    const steps: Step[] = [
      { claim: TOO_LITTLE },
      { claim: 4_096 * MIB },
      { claim: HONEST },
      "grow newest",
      "leave helper",
      "end oldest",
    ];
    let cases = 0;
    let startedBeside = 0;
    let waited = 0;
    const play = async (order: Step[]) => {
      const f = setup();
      const claimed = new Map<number, { declared: number; committed: number }>();
      const running = new Set<number>();
      const helpers = new Map<number, number>();
      const settle = () => {
        const fresh = [...claimed.keys()].filter(
          (pid) => !running.has(pid) && f.state(pid) === "running",
        );
        const before = running.size;
        for (const pid of fresh) running.add(pid);
        waited += [...claimed.keys()].filter((pid) => f.state(pid) === "waiting").length;
        // A run with no other running is started whatever else holds memory, so none waits forever.
        if (!fresh.length || running.size < 2) return;
        startedBeside += before ? 1 : 0;
        let takesBack = 0;
        let held = [...helpers.values()].reduce((sum, bytes) => sum + bytes, 0);
        for (const pid of running) {
          const run = claimed.get(pid);
          const { declared, committed } = run ?? { declared: 0, committed: 0 };
          const grown = committed === WHOLE.committedBytes;
          const share = Math.ceil(declared * 0.6);
          const reserved = grown && WHOLE.residentBytes > share ? declared : share;
          held += Math.max(reserved, committed);
          takesBack = Math.max(takesBack, declared - reserved);
        }
        held += takesBack;
        // The first of two started in one pass may have started alone, past what a helper holds.
        if (before) expect(held, JSON.stringify(order)).toBeLessThanOrEqual(CEILING);
      };
      const programs = () => [...running].filter((pid) => claimed.has(pid));
      f.observe();
      for (const step of order) {
        if (typeof step === "object") {
          const { pid } = await f.claim(step.claim);
          claimed.set(pid, { declared: step.claim, committed: 9 * MIB });
        } else if (step === "grow newest") {
          const pid = programs().at(-1);
          const run = pid === undefined ? undefined : claimed.get(pid);
          if (pid === undefined || !run) continue;
          f.grow(pid, WHOLE);
          run.committed = WHOLE.committedBytes;
        } else {
          const pid = programs()[0];
          if (pid === undefined) continue;
          const helper = step === "leave helper";
          f.end(pid, helper ? WHOLE : undefined);
          running.delete(pid);
          claimed.delete(pid);
          if (helper) helpers.set(pid, WHOLE.committedBytes);
        }
        settle();
        f.observe();
        settle();
      }
      f.line.dispose();
    };
    const walk = async (order: Step[]): Promise<void> => {
      if (order.length === 4) {
        cases += 1;
        await play(order);
        return;
      }
      for (const step of steps) await walk([...order, step]);
    };
    await walk([]);
    expect(cases).toBe(6 ** 4);
    // The steps reach both outcomes, so the rule is not met by never starting a second run.
    expect(startedBeside).toBeGreaterThan(0);
    expect(waited).toBeGreaterThan(0);
  }, 60_000);
});
