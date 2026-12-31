import { expect, it, vi } from "vitest";
import type { CrewEntry } from "../silence/memoryRule";
import { CrewPrograms } from "./crewPrograms";
import type { RunningGroup } from "./loadLine";
import { ProcessRoots } from "./processRoots";
import { ShellGroups } from "./shellGroups";

/**
 * INF-24056's approved plan: the server posts to the guard what it starts for
 * its crew, so the guard still knows it "when the main server is stalled".
 */

/** The births the system gives each number, in the seconds its process table has. */
const BIRTHS: Record<number, string> = {
  201: "1798666560.25",
  202: "1798666561.5",
  203: "1798666562.75",
};
const at = (pid: number) => new Date(Math.floor(Number(BIRTHS[pid])) * 1_000).toISOString();

function ledger() {
  const births = { ...BIRTHS };
  const groups = new Set([201, 202, 203]);
  const roots = new ProcessRoots();
  const shellGroups = new ShellGroups();
  let runs: (running: readonly RunningGroup[]) => void = () => {};
  let look = () => {};
  const crew = new CrewPrograms({
    roots,
    birthOf: (pid) => births[pid] ?? null,
    groupExists: (group) => groups.has(group),
    every: (_ms, run) => {
      look = run;
      return () => {};
    },
  });
  /** What the guard knows, as its own process keeps it from the changes. */
  const known = new Map<string, CrewEntry>();
  let said = 0;
  crew.follow(({ put = [], drop = [] }) => {
    said += 1;
    for (const key of drop) known.delete(key);
    for (const [key, entry] of put) known.set(key, entry);
  });
  crew.attach({
    shellGroups,
    loadLine: {
      followRunning: (listener) => {
        runs = listener;
        return () => {};
      },
    },
  });
  return {
    births,
    groups,
    roots,
    shellGroups,
    crew,
    runs: (now: readonly RunningGroup[]) => runs(now),
    look: () => look(),
    said: () => said,
    known: () => [...known.values()],
  };
}

it("posts each command, session and browser under its birth, and takes back each that ended", () => {
  const { roots, known, crew } = ledger();
  const ended = [
    roots.add(201, "795ec4ec"),
    roots.add(202, "795ec4ec", "session"),
    roots.addOwnBrowser(203),
  ];
  const all = [
    { kind: "command", owner: "795ec4ec", pid: 201, birth: BIRTHS[201] },
    { kind: "session", owner: "795ec4ec", pid: 202, birth: BIRTHS[202] },
    { kind: "browser", pid: 203, birth: BIRTHS[203] },
  ];
  expect(known()).toEqual(all);
  // A guard started again hears everything there is at once.
  const next: unknown[] = [];
  crew.follow(({ put = [] }) => next.push(...put.map(([, entry]) => entry)));
  expect(next).toEqual(all);
  for (const end of ended) end();
  expect(known()).toEqual([]);
});

it("posts when a session ran its first command inside its own group, and no later one", () => {
  const { roots, known } = ledger();
  roots.add(201, "795ec4ec");
  roots.add(202, "795ec4ec", "session");
  for (const pid of [201, 202]) roots.runsCommand(pid, 1_798_666_570_900);
  roots.runsCommand(202, 1_798_666_599_000);
  expect(known()).toEqual([
    { kind: "command", owner: "795ec4ec", pid: 201, birth: BIRTHS[201] },
    {
      kind: "session",
      owner: "795ec4ec",
      commandsSince: 1_798_666_570,
      pid: 202,
      birth: BIRTHS[202],
    },
  ]);
});

it("posts a shell's group also once its shell ended, and not one another program leads now", () => {
  const { shellGroups, births, known, groups, look } = ledger();
  shellGroups.add(201, "795ec4ec", at(201));
  delete births[202];
  shellGroups.add(202, "795ec4ec", at(202));
  births[203] = "1798669999.5";
  shellGroups.add(203, "795ec4ec", at(203));
  expect(known()).toEqual([
    { kind: "shell", owner: "795ec4ec", group: 201, birth: BIRTHS[201] },
    { kind: "shell", owner: "795ec4ec", group: 202, birth: null },
  ]);
  groups.delete(201);
  look();
  expect(known()).toMatchObject([{ group: 202 }]);
  shellGroups.forget("795ec4ec");
  expect(known()).toEqual([]);
});

it("posts a run with what it declared, again only once its task is shown, and drops it as it leaves the line", () => {
  const { runs, known, said } = ledger();
  const run: RunningGroup = {
    id: "a6e8e1e1",
    group: 201,
    started: at(201),
    owner: null,
    declaredBytes: 8_589_934_592,
  };
  runs([run]);
  const posted = {
    kind: "run",
    owner: null,
    group: 201,
    birth: BIRTHS[201],
    id: "a6e8e1e1",
    declaredBytes: 8_589_934_592,
  };
  expect(known()).toEqual([posted]);
  const before = said();
  runs([run]);
  expect(said()).toBe(before);
  runs([{ ...run, owner: "795ec4ec" }]);
  expect(known()).toEqual([{ ...posted, owner: "795ec4ec" }]);
  runs([]);
  expect(known()).toEqual([]);
});

/**
 * The captain's words allow a stop only of what is "outside the line or far over its declared size",
 * so a run is one to the guard also where the clock its start was read by has moved.
 */
it("still posts a run whose start reads an hour off, tied to no task", () => {
  const { runs, known } = ledger();
  const started = new Date((Math.floor(Number(BIRTHS[201])) - 3_600) * 1_000).toISOString();
  const declaredBytes = 8_589_934_592;
  runs([{ id: "a6e8e1e1", group: 201, started, owner: "795ec4ec", declaredBytes }]);
  expect(known()).toEqual([
    { kind: "run", owner: null, group: 201, birth: BIRTHS[201], id: "a6e8e1e1", declaredBytes },
  ]);
});

it("ties a run to its task in the hour that comes twice as daylight saving ends", () => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  try {
    const { runs, births, known } = ledger();
    // 1:30am standard time on November 1, 2026; the process table's text reads as the first 1:30am.
    births[201] = String(Date.parse("2026-11-01T09:30:00.250Z") / 1_000);
    const started = "Sun Nov  1 01:30:00 2026";
    expect(new Date(started).toISOString()).toBe("2026-11-01T08:30:00.000Z");
    runs([{ id: "a6e8e1e1", group: 201, started, owner: "795ec4ec", declaredBytes: 1 }]);
    expect(known()).toMatchObject([{ owner: "795ec4ec", birth: births[201] }]);
  } finally {
    vi.unstubAllEnvs();
  }
});
