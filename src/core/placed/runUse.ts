import type { GroupOwners } from "./groupOwners";
import { addReading, round } from "./loadOrder";
import { type Held, shownTheTasks } from "./loadRunCalls";
import { memoryOf, type ProcessReading } from "./processResources";
import { nextQuietStretch, type QuietStretch } from "./quietStretch";
import { type FindServers, RunPrograms } from "./runPrograms";

/**
 * What the load line's runs use, from each process table it is handed: memory,
 * peaks, processor time and quiet stretches (docs/heavy-runs.md). In memory
 * only, so after a restart a run counts from its first reading.
 */
export class RunUse {
  /** Each run's resident memory; a program two runs share is in the first one's alone. */
  readonly memory = new Map<string, number>();
  /** Whether the newest sampled reading came with a process table to measure groups by. */
  measured = false;
  /**
   * Each running hold's highest summed resident memory, how many readings measured it,
   * and those readings sorted.
   */
  readonly peaks = new Map<string, { bytes: number; readings: number; reads: number[] }>();
  /** Each running hold's quiet stretch. */
  readonly quiet = new Map<string, QuietStretch>();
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
    skip: { exited: ReadonlyMap<string, number>; uncollected: ReadonlySet<string> },
  ): void {
    this.memory.clear();
    this.left = 0;
    this.measured = processes !== null;
    if (!processes) return;
    const held = every.filter((run) => shownTheTasks(run, this.owners));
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
    for (const [id, rows] of counted) this.memory.set(id, memoryOf(rows));
    this.left = memoryOf(left);
    this.readCpu(processes, programs, held, at);
    this.readQuiet(processes, held, at, skip.exited);
    for (const run of held) {
      const bytes = this.memory.get(run.id);
      if (run.state !== "running" || skip.uncollected.has(run.id) || bytes === undefined) continue;
      const peak = this.peaks.get(run.id) ?? { bytes: 0, readings: 0, reads: [] };
      peak.bytes = Math.max(peak.bytes, memoryOf(whole.get(run.id) ?? []));
      peak.readings++;
      addReading(peak.reads, bytes);
      this.peaks.set(run.id, peak);
    }
  }

  /** Every measured run's memory and what departed runs left behind, together. */
  resident(): number {
    let resident = this.left;
    for (const bytes of this.memory.values()) resident += bytes;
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

  /** Moves each running hold's quiet stretch on by one process table (`nextQuietStretch`). */
  private readQuiet(
    processes: readonly ProcessReading[],
    held: readonly Held[],
    at: number,
    exited: ReadonlyMap<string, number>,
  ): void {
    const groups = new Map<number, ProcessReading[]>();
    for (const row of processes) {
      const rows = groups.get(row.group);
      if (rows) rows.push(row);
      else groups.set(row.group, [row]);
    }
    const live = new Set<string>();
    for (const run of held) {
      if (run.state !== "running" || exited.has(run.id)) continue;
      const next = nextQuietStretch(this.quiet.get(run.id), groups.get(run.pid) ?? [], at);
      if (!next) continue;
      live.add(run.id);
      this.quiet.set(run.id, next);
    }
    for (const id of this.quiet.keys()) if (!live.has(id)) this.quiet.delete(id);
  }
}

function add(to: Map<string, ProcessReading[]>, id: string, row: ProcessReading): void {
  const rows = to.get(id);
  if (rows) rows.push(row);
  else to.set(id, [row]);
}
