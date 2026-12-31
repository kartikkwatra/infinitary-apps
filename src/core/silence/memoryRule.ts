/**
 * The hard memory limit's rule (docs/run.md, "The hard memory limit"): when a
 * Mac is about to run out of memory, which one of the crew's programs to stop.
 * It is pure: the guard (./memoryGuard.ts) gives it readings, the process
 * table and what the server said it started, and signals what it answers.
 */

const GIB = 1024 ** 3;

export const MEMORY_TIMES = {
  /** How often the guard reads the Mac's memory while crew programs run. */
  every: 1_000,
  /** Two critical readings within this time are a trigger. */
  criticalWithin: 5_000,
  /** Free disk under this, with swap up by `swapGrowth` within `swapWithin`, is the other. */
  diskFloorBytes: 10 * GIB,
  swapGrowthBytes: GIB,
  swapWithin: 30_000,
  /** How long after the stopped programs are gone the next may be stopped, so the freed memory shows first. */
  afterGone: 5_000,
  /** How long programs that will not go are waited for. */
  unfinished: 10_000,
} as const;

/** Nothing holding less than this share of installed memory is stopped: its end would not save the computer. */
export const SMALLEST_SHARE = 1 / 16;

/** How far past its declared memory a run is before it may be stopped, as its crewmate's notice counts it. */
export const DECLARED_TIMES = 2;

/** One reading of the computer's memory; `at` only goes forward. */
export type MemoryReading = {
  at: number;
  critical: boolean;
  /** Null where the system has not said, which is never low. */
  freeDiskBytes: number | null;
  swapUsedBytes: number | null;
};

export type ProgramKey = { pid: number; birth: string };

/** One row of the process table. */
export type Program = ProgramKey & {
  parent: number;
  group: number;
  /** It ended, and its parent has not collected it yet. */
  ended: boolean;
  bytes: number;
  name: string;
};

/**
 * What the server started or was shown, by its process number and birth
 * (docs/run.md, "The hard memory limit"). A task's `owner` is its id, or the
 * first mate's own conversation.
 */
export type CrewEntry =
  | ({ kind: "command"; owner: string } & ProgramKey)
  /**
   * A crewmate's own model client. `commandsSince`, in the seconds a birth
   * counts, is when one that starts its commands inside its own process group
   * ran the first: what it started itself before then is a helper it keeps.
   */
  | ({ kind: "session"; owner: string; commandsSince?: number } & ProgramKey)
  /** The task browser: never stopped, and nothing under it. */
  | ({ kind: "browser" } & ProgramKey)
  /** A crewmate shell's process group. `birth` is its leader's, null where the leader had ended. */
  | { kind: "shell"; owner: string; group: number; birth: string | null }
  /** A run the heavy-run line let start. `owner` is null where its group was not shown to be the task's. */
  | {
      kind: "run";
      owner: string | null;
      group: number;
      birth: string | null;
      id: string;
      declaredBytes: number;
    };

/** The most memory one stop frees, and how it is signalled. */
export type MemoryStop = {
  owner: string;
  heldBytes: number;
  /** The run it was, or absent for a command outside the line. */
  run?: { id: string; declaredBytes: number };
  /** Groups signalled whole: every living program in each is in `programs`. */
  groups: number[];
  /** Signalled one by one, parents first: they share a group with a program that must go on. */
  singles: ProgramKey[];
  /** Everything it stops. */
  programs: Program[];
};

export type MemoryState = {
  readings: readonly MemoryReading[];
  /** The last stop, until its wait is over. */
  stop: { at: number; programs: readonly ProgramKey[]; goneAt: number | null } | null;
  /** Programs signalled once already: a second signal ends nothing more. */
  signalled: readonly ProgramKey[];
};

export const MEMORY_BEGINS: MemoryState = { readings: [], stop: null, signalled: [] };

export type MemoryPlace = {
  /** The app this guard is for: it, and every program above it, goes on. */
  app: number;
  installedBytes: number;
  /** Whether a program by this name runs a simulator or a virtual machine. */
  machine: (name: string) => boolean;
};

/** Whether the readings kept show the computer about to run out, the newest among them. */
export function memoryTrigger(readings: readonly MemoryReading[]): "pressure" | "disk" | null {
  const newest = readings.at(-1);
  if (!newest) return null;
  const before = readings.slice(0, -1);
  if (
    newest.critical &&
    before.some(({ at, critical }) => critical && newest.at - at <= MEMORY_TIMES.criticalWithin)
  )
    return "pressure";
  const { freeDiskBytes, swapUsedBytes } = newest;
  if (
    freeDiskBytes !== null &&
    swapUsedBytes !== null &&
    freeDiskBytes < MEMORY_TIMES.diskFloorBytes &&
    before.some(
      (reading) =>
        reading.swapUsedBytes !== null &&
        newest.at - reading.at <= MEMORY_TIMES.swapWithin &&
        swapUsedBytes - reading.swapUsedBytes >= MEMORY_TIMES.swapGrowthBytes,
    )
  )
    return "disk";
  return null;
}

/** Keeps a reading. `list` says whether the process table is needed now; without it nothing can be stopped. */
export function readMemory(
  state: MemoryState,
  reading: MemoryReading,
): { state: MemoryState; list: boolean } {
  const readings = [...state.readings, reading].filter(
    ({ at }) => reading.at - at <= MEMORY_TIMES.swapWithin,
  );
  const next = { ...state, readings };
  const { stop } = state;
  const list = stop
    ? stop.goneAt === null ||
      (reading.at - stop.goneAt >= MEMORY_TIMES.afterGone && memoryTrigger(readings) !== null)
    : memoryTrigger(readings) !== null;
  return { state: next, list };
}

/** What the newest reading and the process table at it ask for: at most one stop. */
export function nextMemoryStop(
  state: MemoryState,
  table: readonly Program[],
  crew: Iterable<CrewEntry>,
  place: MemoryPlace,
): { state: MemoryState; stop: MemoryStop | null } {
  const at = state.readings.at(-1)?.at;
  if (at === undefined) return { state, stop: null };
  let next = state;
  if (next.stop) {
    const { stop } = next;
    if (stop.goneAt === null) {
      const living = new Set(table.filter(({ ended }) => !ended).map(keyOf));
      if (!stop.programs.some((program) => living.has(keyOf(program))))
        // The memory just freed shows only in readings from now on.
        next = {
          ...next,
          stop: { ...stop, goneAt: at },
          readings: next.readings.filter((reading) => reading.at >= at),
        };
      else if (at - stop.at >= MEMORY_TIMES.unfinished)
        next = {
          ...next,
          stop: null,
          readings: next.readings.filter((reading) => reading.at > stop.at),
        };
    } else if (at - stop.goneAt >= MEMORY_TIMES.afterGone) next = { ...next, stop: null };
    if (next.stop) return { state: next, stop: null };
  }
  if (memoryTrigger(next.readings) === null) return { state: next, stop: null };
  const present = new Set(table.map(keyOf));
  const signalled = next.signalled.filter((program) => present.has(keyOf(program)));
  const stop = largestCrewProgram(table, crew, place, signalled);
  if (!stop) return { state: { ...next, signalled }, stop: null };
  const programs = stop.programs.map(({ pid, birth }) => ({ pid, birth }));
  return {
    state: {
      ...next,
      stop: { at, programs, goneAt: null },
      signalled: [...signalled, ...programs],
    },
    stop,
  };
}

const keyOf = ({ pid, birth }: ProgramKey) => `${pid} ${birth}`;

/** The command or run holding the most of those that may be stopped, or null. */
export function largestCrewProgram(
  table: readonly Program[],
  crew: Iterable<CrewEntry>,
  place: MemoryPlace,
  signalled: readonly ProgramKey[] = [],
): MemoryStop | null {
  const past = new Set(signalled.map(keyOf));
  const living = table.filter((program) => !program.ended && !past.has(keyOf(program)));
  const byPid = new Map(table.map((program) => [program.pid, program]));

  const commands = new Map<number, string>();
  const sessions = new Map<number, Extract<CrewEntry, { kind: "session" }>>();
  const browsers = new Set<number>();
  const shells = new Map<number, string>();
  const runs = new Map<number, Extract<CrewEntry, { kind: "run" }>>();
  for (const entry of crew) {
    if (entry.kind === "shell" || entry.kind === "run") {
      const leader = byPid.get(entry.group);
      // A number is given to a new program only once no group has it, so a leader of another
      // birth means the group named is over.
      if (leader && leader.birth !== entry.birth) continue;
      if (entry.kind === "run") runs.set(entry.group, entry);
      else shells.set(entry.group, entry.owner);
      continue;
    }
    if (byPid.get(entry.pid)?.birth !== entry.birth) continue;
    if (entry.kind === "browser") browsers.add(entry.pid);
    else if (entry.kind === "command") commands.set(entry.pid, entry.owner);
    else sessions.set(entry.pid, entry);
  }

  /** The program and each one above it, nearest first, short of the app and the system's first process. */
  const chains = new Map<number, Program[]>();
  const chainOf = (program: Program): Program[] => {
    const known = chains.get(program.pid);
    if (known) return known;
    const chain: Program[] = [];
    const seen = new Set<number>();
    for (
      let at: Program | undefined = program;
      at && at.pid > 1 && at.pid !== place.app && !seen.has(at.pid);
      at = byPid.get(at.parent)
    ) {
      seen.add(at.pid);
      chain.push(at);
    }
    chains.set(program.pid, chain);
    return chain;
  };
  const ownersAlong = (program: Program): Set<string> => {
    const owners = new Set<string>();
    for (const { pid, group } of chainOf(program))
      for (const owner of [
        commands.get(pid),
        sessions.get(pid)?.owner,
        shells.get(group),
        runs.get(group)?.owner,
      ])
        if (owner) owners.add(owner);
    return owners;
  };
  /** The one task a program is tied to by this table, or null where there is none or more than one. */
  const ownerOf = (program: Program): string | null => {
    let owners = ownersAlong(program);
    // A program whose parent ended is still its group leader's.
    const leader = byPid.get(program.group);
    if (!owners.size && leader && !leader.ended) owners = ownersAlong(leader);
    const [owner] = owners;
    return owners.size === 1 && owner !== undefined ? owner : null;
  };

  const above = new Set<number>([place.app]);
  for (let at = byPid.get(place.app); at && !above.has(at.parent); at = byPid.get(at.parent))
    above.add(at.parent);
  const isMachine = ({ name }: Program) => place.machine(name);
  const mustGoOn = (program: Program) =>
    above.has(program.pid) ||
    sessions.has(program.pid) ||
    program.birth === "" ||
    chainOf(program).some((one) => browsers.has(one.pid) || isMachine(one));
  const goesOn = new Set(living.filter(mustGoOn).map(({ pid }) => pid));
  const foreign = new Set(
    living.filter((program) => ownerOf(program) === null).map(({ pid }) => pid),
  );
  /** Groups no signal goes to whole: one of their programs must go on, or is not the crew's. */
  const shared = new Set<number>([0, 1]);
  for (const { pid, group } of living)
    if (goesOn.has(pid) || foreign.has(pid) || above.has(pid)) shared.add(group);
  /** A program with one below it that must go on, such as the shell a virtual machine runs from, goes on too. */
  const holdsUp = new Set<number>();
  for (const program of living)
    if (goesOn.has(program.pid)) for (const { pid } of chainOf(program)) holdsUp.add(pid);

  /**
   * The number that names the command `program` is part of, where its group is not stopped whole: a
   * crew shell's group is one command's, and in a session's own group each command has a topmost program.
   */
  const commandOf = (program: Program): number | null => {
    let top: number | null = null;
    const chain = chainOf(program);
    for (const [index, one] of chain.entries()) {
      if (one.group !== program.group) break;
      if (sessions.has(one.pid)) return null;
      if (commands.has(one.pid)) top = one.pid;
      const since = sessions.get(chain[index + 1]?.pid ?? 0)?.commandsSince;
      // Its shell may have become the program it ran, so no name tells a command.
      if (since !== undefined && Number(one.birth) >= since) return one.pid;
    }
    return shells.has(program.group) ? program.group : top;
  };

  type Unit = { owner: string; run?: Extract<CrewEntry, { kind: "run" }>; programs: Program[] };
  const units = new Map<string, Unit>();
  for (const program of living) {
    const owner = ownerOf(program);
    if (owner === null || goesOn.has(program.pid) || holdsUp.has(program.pid)) continue;
    const run = chainOf(program).flatMap(({ group }) => runs.get(group) ?? [])[0];
    let key: string;
    if (run) key = `run:${run.group}`;
    else if (!shared.has(program.group)) key = `group:${program.group}`;
    else {
      const command = commandOf(program);
      if (command === null) continue;
      key = `command:${command}`;
    }
    const unit = units.get(`${key} ${owner}`) ?? {
      owner,
      ...(run ? { run } : {}),
      programs: [],
    };
    unit.programs.push(program);
    units.set(`${key} ${owner}`, unit);
  }

  let largest: { unit: Unit; heldBytes: number } | null = null;
  for (const unit of units.values()) {
    const heldBytes = unit.programs.reduce((sum, { bytes }) => sum + bytes, 0);
    if (heldBytes < place.installedBytes * SMALLEST_SHARE) continue;
    if (unit.run && heldBytes < unit.run.declaredBytes * DECLARED_TIMES) continue;
    if (!largest || heldBytes > largest.heldBytes) largest = { unit, heldBytes };
  }
  if (!largest) return null;
  const { unit, heldBytes } = largest;
  const stopped = new Set(unit.programs.map(({ pid }) => pid));
  const whole = (group: number) =>
    !shared.has(group) &&
    living.every((program) => program.group !== group || stopped.has(program.pid));
  const groups = [...new Set(unit.programs.map(({ group }) => group))].filter(whole);
  return {
    owner: unit.owner,
    heldBytes,
    ...(unit.run ? { run: { id: unit.run.id, declaredBytes: unit.run.declaredBytes } } : {}),
    groups,
    // A parent ended first starts nothing in its child's place.
    singles: unit.programs
      .filter(({ group }) => !groups.includes(group))
      .sort((a, b) => chainOf(a).length - chainOf(b).length)
      .map(({ pid, birth }) => ({ pid, birth })),
    programs: unit.programs,
  };
}
