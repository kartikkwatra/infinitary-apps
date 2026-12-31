import { expect, it } from "vitest";
import {
  type CrewEntry,
  largestCrewProgram,
  MEMORY_BEGINS,
  type MemoryReading,
  type MemoryState,
  type MemoryStop,
  memoryTrigger,
  nextMemoryStop,
  type Program,
  readMemory,
} from "./memoryRule";

/**
 * INF-24056's approved plan, its eight rules, under the captain's "immediately
 * stop the process group using the most memory if it is outside the line or
 * far over its declared size" and "Never stop Infinitary itself or the claude
 * sessions". Rules 1 to 4 and 6 are tried over every small process tree here,
 * and 5 and 7 over every order of readings; each expected answer is worked
 * out from the tree and the readings, never from the rule's own steps. Rule 8
 * is memoryStops.bounded.test.ts's.
 */

const APP = 10;
const UNIT = 1_000;
/** Installed memory whose sixteenth is one unit. */
const PLACE = { app: APP, installedBytes: 16 * UNIT, machine: (name: string) => name === "vm" };

type Role =
  | "none"
  | "command A"
  | "command B"
  | "session A"
  | "browser"
  | "vm"
  | "run A"
  | "shell A"
  | "shell B"
  | "stale A";
type Shape = { parent: number; group: number; role: Role; units: number };

/** The program numbers a tree's programs take, above the app and the system's first process. */
const PIDS = [21, 22, 23];
const birthOf = (pid: number) => `${pid}.5`;

function treeOf(shapes: readonly Shape[]): { table: Program[]; crew: CrewEntry[] } {
  const row = (pid: number, parent: number, group: number, bytes: number, name: string) => ({
    pid,
    parent,
    group,
    birth: birthOf(pid),
    ended: false,
    bytes,
    name,
  });
  const table = [row(5, 1, 5, 9 * UNIT, "starter"), row(APP, 5, 5, 9 * UNIT, "app")];
  const crew: CrewEntry[] = [];
  for (const [index, { parent, group, role, units }] of shapes.entries()) {
    const pid = PIDS[index] ?? 0;
    table.push(row(pid, parent, group, units * UNIT, role === "vm" ? "vm" : "tool"));
    const birth = birthOf(pid);
    if (role === "command A" || role === "command B")
      crew.push({ kind: "command", owner: role.slice(-1), pid, birth });
    if (role === "session A") crew.push({ kind: "session", owner: "A", pid, birth });
    if (role === "browser") crew.push({ kind: "browser", pid, birth });
    if (role === "run A")
      crew.push({ kind: "run", owner: "A", group: pid, birth, id: "run", declaredBytes: UNIT });
    if (role === "shell A" || role === "shell B")
      crew.push({ kind: "shell", owner: role.slice(-1), group: pid, birth });
    // The number was a command's once, and another program has it now.
    if (role === "stale A") crew.push({ kind: "command", owner: "A", pid, birth: "1.5" });
  }
  return { table, crew };
}

const ROLES: Role[] = [
  "none",
  "command A",
  "command B",
  "session A",
  "browser",
  "vm",
  "run A",
  "shell A",
  "shell B",
  "stale A",
];

/** Every tree of up to three programs: each under the app, the system or an earlier one, in its parent's, an earlier one's or its own group. */
function* trees(count: number, before: readonly Shape[] = []): Generator<readonly Shape[]> {
  if (before.length === count) {
    yield before;
    return;
  }
  const index = before.length;
  const pid = PIDS[index] ?? 0;
  const earlier = PIDS.slice(0, index);
  for (const parent of [1, APP, ...earlier])
    for (const group of [5, ...new Set(before.map((shape) => shape.group)), pid].filter(
      (one, at, all) => all.indexOf(one) === at,
    ))
      for (const role of ROLES) {
        // A run and a shell claim are of the group their program leads.
        if (/^(run|shell)/.test(role) && group !== pid) continue;
        for (const units of [1, 3])
          yield* trees(count, [...before, { parent, group, role, units }]);
      }
}

/** What the plan says of one tree, read from its shapes alone. */
function judged(shapes: readonly Shape[]) {
  const at = (pid: number) => shapes[PIDS.indexOf(pid)];
  const chain = (pid: number): number[] => {
    const shape = at(pid);
    return shape ? [pid, ...chain(shape.parent)] : [];
  };
  const claims = (pid: number) =>
    chain(pid).flatMap((one) => {
      const own = at(one)?.role ?? "none";
      const leader = at(at(one)?.group ?? 0)?.role ?? "none";
      return [
        /^(command|session) /.test(own) ? own.slice(-1) : "",
        /^(run|shell) /.test(leader) ? leader.slice(-1) : "",
      ].filter(Boolean);
    });
  const ownersOf = (pid: number) => {
    const own = new Set(claims(pid));
    return own.size ? own : new Set(claims(at(pid)?.group ?? 0));
  };
  const kept = (pid: number) =>
    at(pid)?.role === "session A" ||
    chain(pid).some((one) => /^(browser|vm)$/.test(at(one)?.role ?? ""));
  const runOf = (pid: number) =>
    chain(pid)
      .map((one) => at(one)?.group ?? 0)
      .find((group) => at(group)?.role === "run A");
  return { at, chain, ownersOf, kept, runOf };
}

it("stops only programs of one task, never one that must go on, a run only at twice its size, and the most of what it may, in every tree of up to 3 programs", () => {
  let tried = 0;
  const stops = { whole: 0, singles: 0, run: 0, partOfShell: 0, underSession: 0 };
  const wrong: string[] = [];
  for (const count of [1, 2, 3])
    for (const shapes of trees(count)) {
      // Three programs try both sizes only where the first two differ in size.
      if (count === 3 && shapes[0]?.units === shapes[1]?.units && shapes[2]?.units === 1) continue;
      const { table, crew } = treeOf(shapes);
      const stop = largestCrewProgram(table, crew, PLACE);
      tried += 1;
      const facts = judged(shapes);
      const fail = (why: string) => {
        if (wrong.length < 5)
          wrong.push(`${why}: ${JSON.stringify(shapes)} -> ${JSON.stringify(stop)}`);
      };
      const pids = PIDS.slice(0, count);
      if (stop) {
        const reached = new Set([
          ...stop.singles.map(({ pid }) => pid),
          ...table.filter(({ group }) => stop.groups.includes(group)).map(({ pid }) => pid),
        ]);
        for (const pid of reached) {
          const owners = facts.ownersOf(pid);
          if (owners.size !== 1 || !owners.has(stop.owner)) fail("rule 1");
          if (!facts.at(pid) || facts.kept(pid)) fail("rule 2");
        }
        if (reached.size !== stop.programs.length) fail("says less than it stops");
        if (stop.groups.some((group) => group <= 1) || stop.singles.some(({ pid }) => pid <= 1))
          fail("rule 3");
        const held = [...reached].reduce((sum, pid) => sum + (facts.at(pid)?.units ?? 0), 0);
        if (held * UNIT !== stop.heldBytes || held < 1) fail("its size");
        const runs = new Set([...reached].map(facts.runOf));
        if (
          runs.size !== 1 ||
          ([...runs][0] !== undefined) !== (stop.run !== undefined) ||
          (stop.run && held < 2)
        )
          fail("rule 4");
        if (stop.run) stops.run += 1;
        if (stop.groups.length) stops.whole += 1;
        if (stop.singles.length) stops.singles += 1;
      }
      // Rule 6, against what plainly may be stopped: a group whose every program is one task's, with
      // none that must go on in it or below it, and no run in reach.
      const groups = [...new Set(pids.map((pid) => facts.at(pid)?.group ?? 0))];
      for (const group of groups) {
        const members = pids.filter((pid) => facts.at(pid)?.group === group);
        const owners = new Set(
          members.flatMap((pid) => {
            const own = facts.ownersOf(pid);
            return own.size === 1 ? [...own] : ["?"];
          }),
        );
        const below = pids.filter((pid) => facts.chain(pid).some((one) => members.includes(one)));
        if (group === 5 || owners.size !== 1 || owners.has("?") || below.some(facts.kept)) continue;
        if (members.some((pid) => facts.runOf(pid) !== undefined)) continue;
        const units = members.reduce((sum, pid) => sum + (facts.at(pid)?.units ?? 0), 0);
        if (!stop || stop.heldBytes < units * UNIT) fail("rule 6");
      }
      // The page: where such a group holds a program that must go on, or is not the task's, "the
      // command's own programs in it are stopped one by one". A crew shell's group is one command.
      for (const shell of pids.filter((pid) => /^shell/.test(facts.at(pid)?.role ?? ""))) {
        const inGroup = pids.filter((pid) => facts.at(pid)?.group === shell);
        const own = inGroup.filter((pid) => {
          const owners = facts.ownersOf(pid);
          const above = facts.chain(pid);
          return (
            owners.size === 1 &&
            owners.has(facts.at(shell)?.role.slice(-1) ?? "") &&
            facts.runOf(pid) === undefined &&
            !above.some((one) => inGroup.includes(one) && facts.at(one)?.role === "session A") &&
            !pids.some((one) => facts.kept(one) && facts.chain(one).includes(pid))
          );
        });
        const units = own.reduce((sum, pid) => sum + (facts.at(pid)?.units ?? 0), 0);
        if (own.length === 0) continue;
        if (!stop || stop.heldBytes < units * UNIT) fail("rule 6, one by one");
        else if (own.length < inGroup.length) {
          stops.partOfShell += 1;
          // A Claude command: its shell leads a group of its own below the session.
          if (facts.chain(shell).some((one) => facts.at(one)?.role === "session A"))
            stops.underSession += 1;
        }
      }
      for (const run of pids.filter((pid) => facts.at(pid)?.role === "run A")) {
        const members = pids.filter((pid) => facts.runOf(pid) === run);
        const clean = members.every((pid) => facts.ownersOf(pid).size === 1);
        const below = pids.filter((pid) => facts.chain(pid).some((one) => members.includes(one)));
        const units = members.reduce((sum, pid) => sum + (facts.at(pid)?.units ?? 0), 0);
        if (
          clean &&
          !below.some(facts.kept) &&
          units >= 2 &&
          (!stop || stop.heldBytes < units * UNIT)
        )
          fail("rule 6, a run");
      }
    }
  expect(wrong).toEqual([]);
  expect(tried).toBeGreaterThan(100_000);
  expect(Math.min(...Object.values(stops))).toBeGreaterThan(100);
});

/**
 * An Antigravity crewmate's commands share its session's group, which holds the app too. On a Mac
 * `zsh -c 'node build.js'` is `node` itself a moment later, so 41 is a command with no shell above it.
 */
it("stops one command's programs one by one where they share their session's group, and leaves the session and its own helpers", () => {
  const row = (pid: number, parent: number, units: number, name: string): Program => ({
    pid,
    parent,
    group: 5,
    birth: birthOf(pid),
    ended: false,
    bytes: units * UNIT,
    name,
  });
  const table = [
    row(5, 1, 9, "starter"),
    row(APP, 5, 9, "app"),
    row(30, APP, 9, "agy"),
    row(31, 30, 8, "node"),
    row(32, 30, 0, "sh"),
    row(33, 32, 8, "node"),
    row(41, 30, 1, "node"),
    row(42, 41, 3, "esbuild"),
    row(51, 30, 0, "-zsh"),
    row(52, 51, 2, "tsc"),
  ];
  const session = { kind: "session", owner: "A", pid: 30, birth: birthOf(30) } as const;
  const stop = largestCrewProgram(table, [{ ...session, commandsSince: 41 }], PLACE);
  expect(stop).toMatchObject({ owner: "A", groups: [], heldBytes: 4 * UNIT });
  expect(stop?.singles.map(({ pid }) => pid)).toEqual([41, 42]);
  // Another client's group holds only its own helpers, since its commands lead groups of their own.
  expect(largestCrewProgram(table, [session], PLACE)).toBeNull();
});

/** Rule 3, "a process number whose program started at another time", for a group's leader and a claim kept after its leader ended. */
it("takes a shell's group for its task only while no other program leads it", () => {
  const table = (leader: Partial<Program> | null): Program[] => [
    ...(leader
      ? [
          {
            pid: 60,
            parent: 1,
            group: 60,
            birth: "60.5",
            ended: false,
            bytes: 0,
            name: "sh",
            ...leader,
          },
        ]
      : []),
    { pid: 61, parent: 1, group: 60, birth: "61.5", ended: false, bytes: 4 * UNIT, name: "node" },
  ];
  const shell = (birth: string | null): CrewEntry[] => [
    { kind: "shell", owner: "A", group: 60, birth },
  ];
  const groups = (rows: Program[], birth: string | null) =>
    largestCrewProgram(rows, shell(birth), PLACE)?.groups ?? null;
  expect(groups(table({}), "60.5")).toEqual([60]);
  expect(groups(table(null), "60.5")).toEqual([60]);
  expect(groups(table(null), null)).toEqual([60]);
  expect(groups(table({ birth: "70.5" }), "60.5")).toBeNull();
  expect(groups(table({ birth: "70.5" }), null)).toBeNull();
});

const GIB = 1024 ** 3;
/** A second or two and a half between looks, so every wait's edge falls on a look and between two. */
const LOOKS = {
  calm: { critical: false, freeDiskBytes: 100 * GIB, swap: 0 },
  critical: { critical: true, freeDiskBytes: 100 * GIB, swap: 0 },
  swapping: { critical: false, freeDiskBytes: 9 * GIB, swap: 1 },
  lowDisk: { critical: false, freeDiskBytes: 9 * GIB, swap: 0 },
  roomySwap: { critical: false, freeDiskBytes: 10 * GIB, swap: 1 },
} as const;
type Look = keyof typeof LOOKS;
const MOST_LOOKS = 7;

/** Two commands of 4 and 2 units; how long a stopped one stays listed, in looks. */
it.each([
  { stepMs: 2_500, lingers: 0 },
  { stepMs: 2_500, lingers: 1 },
  { stepMs: 2_500, lingers: 9 },
  { stepMs: 5_000, lingers: 9 },
  { stepMs: 31_000, lingers: 0 },
])(
  "stops only while a trigger holds at the newest reading and never inside the last stop's wait, in every order of 7 looks $stepMs ms apart where a stopped program stays $lingers looks",
  ({ stepMs, lingers }) => {
    let orders = 0;
    let seconds = 0;
    const wrong: string[] = [];
    type Past = { reading: MemoryReading; look: Look };
    type Ended = { at: number; pid: number; goneAt: number };

    /** The trigger as the captain's words and the plan's numbers give it, from the looks since `since`. */
    const holds = (past: readonly Past[], since: number) => {
      const from = past.filter(({ reading }) => reading.at >= since).map(({ reading }) => reading);
      const newest = from.pop();
      if (!newest) return false;
      const critical =
        newest.critical && from.some((one) => one.critical && newest.at - one.at <= 5_000);
      const swap = newest.swapUsedBytes ?? 0;
      const disk =
        (newest.freeDiskBytes ?? 0) < 10 * GIB &&
        from.some((one) => newest.at - one.at <= 30_000 && swap - (one.swapUsedBytes ?? 0) >= GIB);
      return critical || disk;
    };

    const visit = (
      state: MemoryState,
      past: readonly Past[],
      ended: readonly Ended[],
      swap: number,
    ) => {
      if (past.length === MOST_LOOKS) return;
      for (const look of Object.keys(LOOKS) as Look[]) {
        const { critical, freeDiskBytes, swap: more } = LOOKS[look];
        const at = past.length * stepMs;
        const swapUsedBytes = (swap + more) * GIB;
        const reading = { at, critical, freeDiskBytes, swapUsedBytes };
        const now = [...past, { reading, look }];
        const read = readMemory(state, reading);
        const table: Program[] = [
          { pid: 71, units: 4 },
          { pid: 72, units: 2 },
        ].flatMap(({ pid, units }) => {
          const end = ended.find((one) => one.pid === pid);
          if (end && at >= end.goneAt) return [];
          return [
            {
              pid,
              parent: APP,
              group: pid,
              birth: birthOf(pid),
              ended: false,
              bytes: units * UNIT,
              name: "x",
            },
          ];
        });
        const crew = [71, 72].map(
          (pid): CrewEntry => ({ kind: "command", owner: "A", pid, birth: birthOf(pid) }),
        );
        const next: { state: MemoryState; stop: MemoryStop | null } = read.list
          ? nextMemoryStop(read.state, table, crew, PLACE)
          : { state: read.state, stop: null };
        orders += 1;
        const last = ended.at(-1);
        // The first look that finds it gone, if one did before its 10 seconds were over.
        const seenGone = last && Math.ceil(last.goneAt / stepMs) * stepMs;
        const seen = last && seenGone !== undefined && seenGone > last.at ? seenGone : undefined;
        const gaveUp = last && Math.ceil((last.at + 10_000) / stepMs) * stepMs;
        const finished = seen !== undefined && gaveUp !== undefined && seen <= gaveUp;
        const freeAt = !last ? 0 : finished ? seen + 5_000 : (gaveUp ?? 0);
        const since = !last ? 0 : finished ? seen : last.at + 1;
        const left = [71, 72].filter((pid) => !ended.some((one) => one.pid === pid));
        const due = at >= freeAt && holds(now, since) && left.length > 0;
        const stopped = next.stop?.programs.map(({ pid }) => pid) ?? [];
        if (JSON.stringify(stopped) !== JSON.stringify(due ? left.slice(0, 1) : []))
          if (wrong.length < 5)
            wrong.push(`${stopped} not ${due ? left[0] : "none"}: ${now.map((one) => one.look)}`);
        if (stopped.length && last) seconds += 1;
        const nextEnded = stopped.length
          ? [...ended, { at, pid: stopped[0] ?? 0, goneAt: at + lingers * stepMs + 1 }]
          : ended;
        if (wrong.length < 5) visit(next.state, now, nextEnded, swap + more);
      }
    };
    visit(MEMORY_BEGINS, [], [], 0);
    expect(wrong).toEqual([]);
    expect(orders).toBe(97_655);
    if (stepMs === 2_500) expect(seconds).toBeGreaterThan(0);
  },
);

/** The plan's own numbers, at both sides of each edge. */
it("takes two critical readings within 5 seconds, or under 10 GiB free with swap up 1 GiB in 30 seconds", () => {
  const critical = (at: number) => ({
    at,
    critical: true,
    freeDiskBytes: null,
    swapUsedBytes: null,
  });
  expect(memoryTrigger([critical(0)])).toBeNull();
  expect(memoryTrigger([critical(0), critical(5_000)])).toBe("pressure");
  expect(memoryTrigger([critical(0), critical(5_001)])).toBeNull();
  const disk = (at: number, freeDiskBytes: number, swapUsedBytes: number) => ({
    at,
    critical: false,
    freeDiskBytes,
    swapUsedBytes,
  });
  expect(memoryTrigger([disk(0, GIB, GIB), disk(30_000, 10 * GIB - 1, 2 * GIB)])).toBe("disk");
  expect(memoryTrigger([disk(0, GIB, GIB), disk(30_001, GIB, 2 * GIB)])).toBeNull();
  expect(memoryTrigger([disk(0, GIB, GIB), disk(1_000, 10 * GIB, 2 * GIB)])).toBeNull();
  expect(memoryTrigger([disk(0, GIB, GIB), disk(1_000, GIB, 2 * GIB - 1)])).toBeNull();
});

/** The plan: "Nothing under a sixteenth of installed memory is stopped." */
it("stops nothing under a sixteenth of installed memory", () => {
  const of = (bytes: number) => {
    const { table, crew } = treeOf([{ parent: APP, group: 21, role: "command A", units: 0 }]);
    return largestCrewProgram(
      table.map((row) => (row.pid === 21 ? { ...row, bytes } : row)),
      crew,
      { ...PLACE, installedBytes: 64 * GIB },
    );
  };
  expect(of(4 * GIB)?.heldBytes).toBe(4 * GIB);
  expect(of(4 * GIB - 1)).toBeNull();
});
