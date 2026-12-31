import type { GraphicsReading } from "./graphicsStretch";
import type { GroupOwners } from "./groupOwners";
import { groupSize, type MemorySize } from "./heldMemory";
import { addReading, round } from "./loadOrder";
import { type Held, type RunPeak, shownTheTasks } from "./loadRunCalls";
import { memoryAsDeclared } from "./overAsk";
import { memoryOf, type ProcessReading } from "./processResources";
import { type FindServers, RunPrograms } from "./runPrograms";
import { heldGroups, RunStretches } from "./runStretches";

type Groups = ReadonlyMap<string, readonly ProcessReading[]>;

/** What the line and the reading know beside the table. */
type RunFacts = {
  exited: ReadonlyMap<string, number>;
  uncollected: ReadonlySet<string>;
} & Omit<GraphicsReading, "rows">;

/**
 * What the load line's runs use, from each process table it is handed: memory,
 * peaks, processor time and how long each is quiet or over its ask (docs/heavy-runs.md). In memory
 * only, so after a restart a run counts from its first reading.
 */
export class RunUse {
  /** Each run's memory; a program two runs share is in the first one's alone. Room takes the resident part. */
  readonly memory = new Map<string, MemorySize>();
  /** Whether the newest sampled reading came with a process table to measure groups by. */
  measured = false;
  readonly peaks = new Map<string, RunPeak>();
  readonly stretches = new RunStretches();
  /** Memory of programs whose runs have all left the line, such as an idle build daemon. */
  private left = 0;
  /** Each running hold's processor time over the tables that listed its programs before and after. */
  private readonly spent = new Map<string, { cpuMs: number; overMs: number }>();
  /**
   * Every program's processor time at the newest measured table, by process number and
   * birth: a run's too when it was no run's then, as a warm daemon one later uses.
   */
  private lastCpu: { at: number; ms: Map<string, number> } | undefined;
  private readonly programs: RunPrograms;

  constructor(
    servers?: FindServers,
    private readonly owners?: GroupOwners,
  ) {
    this.programs = new RunPrograms(servers);
  }

  /** Reads one table, or null when the sample came with none, which leaves no memory figure. */
  read(
    processes: ProcessReading[] | null,
    every: readonly Held[],
    at: number,
    facts: RunFacts,
  ): void {
    this.memory.clear();
    this.left = 0;
    this.measured = processes !== null;
    const held = every.filter((run) => shownTheTasks(run, this.owners));
    const running = held.filter((run) => run.state === "running");
    if (!processes) {
      this.readStretches(running, undefined, at, facts);
      return;
    }
    // Resident memory is a reading of this table alone; processor use needs a window.
    const programs = this.programs.read(processes, held, at);
    const counted = new Map<string, ProcessReading[]>();
    // What each run works with, shared programs included, so its peak sizes a run of its own.
    const whole = new Map<string, ProcessReading[]>();
    const left: ProcessReading[] = [];
    for (const row of processes) {
      const runs = programs.get(row.pid);
      if (!runs) continue;
      if (runs[0]) add(counted, runs[0], row);
      else left.push(row);
      for (const id of runs) add(whole, id, row);
    }
    for (const [id, rows] of counted) this.memory.set(id, sizeOf(rows));
    this.left = memoryOf(left);
    this.readCpu(processes, programs, held, at);
    this.readStretches(running, { own: heldGroups(held, processes), counted }, at, facts);
    for (const run of running) {
      const size = this.memory.get(run.id);
      if (facts.uncollected.has(run.id) || size === undefined) continue;
      const peak: RunPeak = this.peaks.get(run.id) ?? { bytes: 0, readings: 0, reads: [] };
      const most = sizeOf(whole.get(run.id) ?? []);
      if (most.committedBytes !== undefined) peak.committed = true;
      else if (most.heldBytes !== undefined) peak.footprint = true;
      peak.bytes = Math.max(peak.bytes, memoryAsDeclared(most));
      peak.readings++;
      addReading(peak.reads, memoryAsDeclared(size));
      this.peaks.set(run.id, peak);
    }
  }

  /** Every measured run's memory and what departed runs left behind, together. */
  resident(): number {
    let resident = this.left;
    for (const { residentBytes } of this.memory.values()) resident += residentBytes;
    return resident;
  }

  /** Processors the run used on average over its readings. */
  cpu(id: string): number | undefined {
    const spent = this.spent.get(id);
    return spent?.overMs ? round(spent.cpuMs / spent.overMs) : undefined;
  }

  forget(id: string): void {
    this.peaks.delete(id);
    this.spent.delete(id);
  }

  takeContainerRuns(): string[] {
    return this.programs.takeContainerRuns();
  }

  /** Adds the processor time each running hold's programs spent since the last measured table. */
  private readCpu(
    processes: readonly ProcessReading[],
    programs: ReadonlyMap<number, string[]>,
    held: readonly Held[],
    at: number,
  ): void {
    const last = this.lastCpu;
    const ms = new Map<string, number>();
    const cpuMs = new Map<string, number>();
    for (const row of processes) {
      if (row.cpuMs === undefined) continue;
      const key = `${row.pid}:${row.started}`;
      ms.set(key, row.cpuMs);
      const spent = Math.max(0, row.cpuMs - (last?.ms.get(key) ?? 0));
      for (const id of programs.get(row.pid) ?? []) cpuMs.set(id, (cpuMs.get(id) ?? 0) + spent);
    }
    this.lastCpu = { at, ms };
    if (!last || at <= last.at) return;
    for (const run of held) {
      const spent = cpuMs.get(run.id);
      if (run.state !== "running" || spent === undefined) continue;
      const before = this.spent.get(run.id) ?? { cpuMs: 0, overMs: 0 };
      this.spent.set(run.id, {
        cpuMs: before.cpuMs + spent,
        overMs: before.overMs + at - last.at,
      });
    }
  }

  /**
   * Moves each running hold's stretches on by one table, or, with none, by a reading that measured
   * none. Quiet is judged by the run's own group; what it holds and spends, by every program counted
   * for it, as its reservation is, so a daemon two runs share is held against one of them alone.
   */
  private readStretches(
    running: readonly Held[],
    tables: { own: Groups; counted: Groups } | undefined,
    at: number,
    { exited, uncollected, busyFraction, someoneUsing }: RunFacts,
  ): void {
    if (tables)
      this.stretches.readQuiet(
        running.filter((run) => !exited.has(run.id)),
        tables.own,
        at,
      );
    // A run that left what its program started still counts: those processes hold the
    // memory and use the graphics chip, and its cancel stops them.
    const collected = running.filter((run) => !uncollected.has(run.id));
    const groups = tables?.counted;
    this.stretches.readOver(collected, groups && { groups, memory: this.memory }, at);
    this.stretches.readGraphics(collected, groups && { groups, busyFraction, someoneUsing }, at);
  }
}

/** What programs hold together, each file they share counted once in their resident memory. */
function sizeOf(rows: readonly ProcessReading[]): MemorySize {
  return { ...groupSize(rows), residentBytes: memoryOf(rows) };
}

function add(to: Map<string, ProcessReading[]>, id: string, row: ProcessReading): void {
  const rows = to.get(id);
  if (rows) rows.push(row);
  else to.set(id, [row]);
}
