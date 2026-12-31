import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appProcesses, savedTasks, WindowsCrew, type WindowsCrewHost } from "./windowsCrew";
import type { CrewRefusal, CrewTask, SavedCrewTask } from "./windowsProcesses";

/**
 * #480 (INF-11789's plan, part 3): every task program on a Windows PC is held
 * under one memory limit set by part 2's ceiling rule, and a task whose
 * program Windows refused memory there is told with part 2's typed fact.
 * Fixture: the reproduction PC's readings - 12,287 MiB installed, the app's
 * four programs at 406,720,512 bytes of private memory together, and a hog
 * whose own job held 10.2 GB when Windows refused it. Windows' own refusal is
 * checked in windowsCrew.integration.test.ts; this file checks what the app
 * makes of what Windows reports.
 */
const INSTALLED = 12_287 * 1024 * 1024;
const APP = [2860, 2908, 5564, 9800];
const APP_COMMITS: [number, number][] = [
  [2860, 18_968_576],
  [2908, 12_050_432],
  [5564, 298_004_480],
  [9800, 77_697_024],
];
const HOG_SHELL = 7120;
const HOG = 7344;
const HOG_TASK: CrewTask = { owner: "task-hog", label: "powershell.exe -File hog.ps1" };
/** The hog's shell's job as the run before a restart saved it; its birth is the shell's start, in Windows' 100 ns ticks. */
const HOG_SAVED: SavedCrewTask = { ...HOG_TASK, pid: HOG_SHELL, started: "win:134101932000000000" };

function lab() {
  const state = {
    now: 1_797_530_000_000,
    limits: [] as number[],
    refusals: [] as CrewRefusal[],
    commits: new Map<number, number>([
      ...APP_COMMITS,
      [HOG_SHELL, 41_000_000],
      [HOG, 10_240_000_000],
    ]),
    members: new Map([[HOG_SHELL, [HOG_SHELL, HOG]]]),
    reopened: false,
    file: [] as SavedCrewTask[],
    writes: [] as SavedCrewTask[][],
    adopting: [] as SavedCrewTask[],
    tasks: new Map([[HOG_SHELL, HOG_TASK]]),
  };
  const host: WindowsCrewHost = {
    jobs: {
      openCrew: (bytes) => {
        state.limits.push(bytes);
        return true;
      },
      crewReopened: () => state.reopened,
      adoptCrewTask: (saved) => {
        state.adopting.push(saved);
        return true;
      },
      crewSaved: () =>
        [...state.tasks].map(([pid, task]) => ({ ...task, pid, started: HOG_SAVED.started })),
      crewRefusals: () => state.refusals.splice(0),
      crewTasks: () => new Map(state.tasks),
      members: () => state.members,
    },
    name: "Local\\Infinitary-crew-lab",
    saved: {
      read: () => state.file,
      write: (tasks) => {
        state.writes.push(tasks);
      },
    },
    totalBytes: () => INSTALLED,
    commits: () => state.commits,
    appPids: () => APP,
    now: () => state.now,
    run: "lab",
  };
  return { state, crew: new WindowsCrew(host) };
}

describe("the Windows crew's memory limit", () => {
  it("sets the limit to installed memory less part 2's reserve, a fifth of memory here", () => {
    const { state, crew } = lab();

    expect(crew.open()).toBe(true);

    // 12,883,853,312 less its fifth, 2,576,770,663 rounded up.
    expect(state.limits).toEqual([10_307_082_649]);
    expect(crew.reading()).toEqual({ ceilingBytes: 10_307_082_649, events: [] });
  });

  it("lowers the limit when the app grows past the reserve, and never raises it", () => {
    const { state, crew } = lab();
    crew.open();

    state.commits.set(5564, 6_000_000_000);
    state.now += 60_000;
    crew.look();
    // The app's 6,108,716,032 bytes and 1 GiB beside them pass half of memory: half is reserved.
    expect(state.limits).toEqual([10_307_082_649, 6_441_926_656]);

    state.commits.set(5564, 298_004_480);
    state.now += 60_000;
    crew.look();
    expect(state.limits).toEqual([10_307_082_649, 6_441_926_656]);
    expect(crew.ceilingBytes()).toBe(6_441_926_656);
  });

  it("tells a refused task once per stretch of refusals, with its programs' memory together", () => {
    const { state, crew } = lab();
    crew.open();

    state.refusals.push({ pid: HOG, task: HOG_TASK }, { pid: HOG, task: HOG_TASK });
    crew.look();
    state.now += 5_000;
    state.refusals.push({ pid: HOG, task: HOG_TASK });
    crew.look();

    const told = {
      taskId: "task-hog",
      kind: "held",
      refused: true,
      program: "powershell.exe -File hog.ps1",
      memoryBytes: 10_281_000_000,
      ceilingBytes: 10_307_082_649,
    };
    expect(crew.reading()?.events).toEqual([{ ...told, id: "lab-1", agoMs: 5_000 }]);

    // Refused again after more than two minutes without a refusal: news again.
    state.now += 125_000;
    state.refusals.push({ pid: HOG, task: HOG_TASK });
    crew.look();
    expect(crew.reading()?.events.map(({ id }) => id)).toEqual(["lab-1", "lab-2"]);
  });
});

describe("what a refused run had committed (#3556)", () => {
  it("is in the refusal's event, at the figure Windows had counted by its last refusal", () => {
    const { state, crew } = lab();
    crew.open();

    state.refusals.push(
      { pid: HOG, task: HOG_TASK, peakBytes: 5_300_000_000 },
      { pid: HOG, task: HOG_TASK, peakBytes: 5_458_886_656 },
    );
    crew.look();

    expect(crew.reading()?.events).toMatchObject([{ committedPeakBytes: 5_458_886_656 }]);
  });
});

describe("a refused program that ended before the look", () => {
  it("is told with what its task's programs held at the look before", () => {
    const { state, crew } = lab();
    crew.open();
    crew.look();

    // The hog ends on its refusal, and its shell with it, before the next look reads the port.
    state.members = new Map();
    state.commits.delete(HOG);
    state.commits.delete(HOG_SHELL);
    state.refusals.push({ pid: HOG, task: HOG_TASK });
    state.now += 5_000;
    crew.look();

    expect(crew.reading()?.events.map(({ memoryBytes }) => memoryBytes)).toEqual([10_281_000_000]);
  });
});

describe("the crew job after an app restart", () => {
  // The captain's pick on INF-14583's review: a restarted app reopens the crew job by its name.
  it("adopts the task jobs the run before saved when it reopens the crew job", () => {
    const { state, crew } = lab();
    state.reopened = true;
    state.file = [HOG_SAVED];

    expect(crew.open()).toBe(true);

    expect(state.adopting).toEqual([HOG_SAVED]);
    expect(crew.adopted()).toBe(1);
  });

  it("adopts nothing into a crew job it made new", () => {
    const { state, crew } = lab();
    state.file = [HOG_SAVED];

    crew.open();

    expect(state.adopting).toEqual([]);
  });

  it("saves the task jobs whenever they change, and only then", () => {
    const { state, crew } = lab();
    crew.open();
    crew.look();
    state.tasks.clear();
    crew.look();
    crew.look();

    expect(state.writes).toEqual([[HOG_SAVED], []]);
  });
});

describe("the saved task jobs file", () => {
  it("gives the next run back what this run saved, and none from a file it cannot read", () => {
    const folder = mkdtempSync(join(tmpdir(), "windows-crew-"));
    try {
      const file = join(folder, "load", "crew-jobs.json");
      expect(savedTasks(file).read()).toEqual([]);

      savedTasks(file).write([HOG_SAVED]);
      expect(savedTasks(file).read()).toEqual([HOG_SAVED]);

      writeFileSync(file, '[{"pid":7120}]');
      expect(savedTasks(file).read()).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the app's own programs", () => {
  it("are this process and what it started, without a task program's tree", () => {
    const rows = [
      { pid: 4, parent: 0 },
      { pid: 2860, parent: 1200 },
      { pid: 2908, parent: 2860 },
      { pid: 5564, parent: 2860 },
      { pid: 9800, parent: 2860 },
      { pid: HOG_SHELL, parent: 2860 },
      { pid: HOG, parent: HOG_SHELL },
      { pid: 8800, parent: 4 },
    ];

    expect(appProcesses(rows, 2860, new Set([HOG_SHELL, HOG])).sort((a, b) => a - b)).toEqual([
      2860, 2908, 5564, 9800,
    ]);
  });
});
