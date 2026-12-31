import { randomUUID } from "node:crypto";
import type { MemoryStopped } from "@shared/memoryStopped";
import type { MacMemory } from "./macMemory";
import {
  type CrewEntry,
  MEMORY_BEGINS,
  MEMORY_TIMES,
  type MemoryPlace,
  type MemoryState,
  type MemoryStop,
  nextMemoryStop,
  type Program,
  type ProgramKey,
  readMemory,
} from "./memoryRule";
import type { MemoryStopsFile } from "./memoryStops";

/** What the server started or saw end since it last said so, each under a key of its own. */
export type CrewChange = {
  put?: readonly (readonly [string, CrewEntry])[];
  drop?: readonly string[];
};

/** What the hard memory limit reaches, each a seam for its test. */
export type MemoryGuardPorts = {
  memory: Omit<MacMemory, "installedBytes">;
  place: MemoryPlace;
  stops: Pick<MemoryStopsFile, "untold" | "add" | "told" | "catchUp">;
  /** Sends SIGKILL to a process, or to a whole group by its negative number; throws as `process.kill` does. */
  kill: (target: number) => void;
  tell: (stops: readonly MemoryStopped[]) => void;
  /** Milliseconds that only go forward. */
  clock: () => number;
  now: () => number;
  log: (line: string) => unknown;
};

/**
 * The guard's side of the hard memory limit (docs/run.md, "The hard memory
 * limit"): it reads the Mac's memory once a second while crew programs run,
 * lists programs only once the readings ask for it, and stops what the rule
 * names (./memoryRule.ts). It asks the server nothing, so it works while the
 * server is stalled.
 */
export class MemoryGuard {
  private readonly crew = new Map<string, CrewEntry>();
  private state: MemoryState = MEMORY_BEGINS;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly ports: MemoryGuardPorts) {
    if (ports.stops.untold.length) ports.tell(ports.stops.untold);
  }

  changed({ put = [], drop = [] }: CrewChange): void {
    for (const key of drop) this.crew.delete(key);
    for (const [key, entry] of put) this.crew.set(key, entry);
    if (this.crew.size === 0) this.stop();
    else this.timer ??= setInterval(() => this.look(), MEMORY_TIMES.every);
  }

  told(id: string): void {
    this.ports.stops.told(id);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  look(): void {
    const { memory, place, stops, clock } = this.ports;
    stops.catchUp();
    const { critical, freeDiskBytes, swapUsedBytes } = memory.reading();
    const reading = { at: clock(), critical, freeDiskBytes, swapUsedBytes };
    const read = readMemory(this.state, reading);
    this.state = read.state;
    if (!read.list) return;
    const table = memory.programs();
    if (!table) return;
    const next = nextMemoryStop(this.state, table, this.crew.values(), place);
    this.state = next.state;
    if (next.stop) this.end(next.stop);
  }

  private end(stop: MemoryStop): void {
    const { stops, now, tell, log } = this.ports;
    let signalled = 0;
    for (const group of stop.groups) {
      // A number names another group only once this one is empty, so one program still in it is enough.
      const still = stop.programs.some(
        (program) => program.group === group && this.same(program, group),
      );
      if (group > 1 && still && this.kill(-group)) signalled += 1;
    }
    for (const { pid, birth } of stop.singles)
      if (pid > 1 && this.same({ pid, birth }) && this.kill(pid)) signalled += 1;
    const most = mostOf(stop.programs);
    // i18n-exempt: a line of the guard's own notes, never shown to a person
    const what = `${stop.programs.length} programs of ${stop.owner} holding ${stop.heldBytes} bytes, most of it in ${most.count} ${most.name}`;
    if (signalled === 0) {
      // i18n-exempt: a line of the guard's own notes, never shown to a person
      void log(`the memory limit could not stop ${what}`);
      return;
    }
    stops.add({
      id: randomUUID(),
      at: now(),
      owner: stop.owner,
      heldBytes: stop.heldBytes,
      ...(stop.run ? { run: stop.run } : {}),
      most,
    });
    tell(stops.untold);
    // i18n-exempt: a line of the guard's own notes, never shown to a person
    void log(`the memory limit stopped ${what}`);
  }

  private same({ pid, birth }: ProgramKey, group?: number): boolean {
    const now = this.ports.memory.program(pid);
    return (
      now !== null &&
      !now.ended &&
      now.birth === birth &&
      (group === undefined || now.group === group)
    );
  }

  private kill(target: number): boolean {
    try {
      this.ports.kill(target);
      return true;
    } catch {
      return false;
    }
  }
}

/** The programs of one name that together hold the most. */
function mostOf(programs: readonly Program[]): { name: string; count: number } {
  const names = new Map<string, { count: number; bytes: number }>();
  for (const { name, bytes } of programs) {
    const sum = names.get(name) ?? { count: 0, bytes: 0 };
    names.set(name, { count: sum.count + 1, bytes: sum.bytes + bytes });
  }
  const [name = "", { count } = { count: 1 }] =
    [...names].sort(([, a], [, b]) => b.bytes - a.bytes)[0] ?? [];
  return { name, count };
}
