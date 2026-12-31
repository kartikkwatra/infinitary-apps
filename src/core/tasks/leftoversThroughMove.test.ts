/**
 * After a first mate's move or a takeover from a kept copy, a stop or
 * program the old home's close could not stop is named under the old home
 * in the memory warning's notice and in the cleanup look, never under the
 * new home (docs/leftover-programs.md, "A first mate's move" and "A
 * takeover"). The old computer keeps its own list in its work, a task's
 * folder there stays until a cleanup look cleared it, and the close reports
 * saved for the old home are named under the entry it returns as.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LeftoversReport } from "@shared/leftoverPrograms";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { bringFirstMateLeft } from "../homeMove/handOver";
import { HandOverJournal } from "../homeMove/handOverJournal";
import { takeStopsLeftHere } from "../homeMove/leavingStops";
import { MOVED_AWAY_DIR } from "../homeMove/record";
import { recordedPressureLeftovers } from "../placed/pressureLeftovers";
import { takeOverKept } from "../standby/takeOverKept";
import { openDatabase } from "../storage/db";
import {
  FIRST_MATE_LEFT_DIR,
  KEPT_INDEX_DIR,
  KEPT_LEFTOVERS_FILE,
  keepLeftovers,
  LeftBehindHere,
  mergeKept,
  readKept,
} from "./leftBehind";
import { noteLeftovers } from "./leftoverPrograms";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

const TASK = "c0ffee01";
const OLD_HOME = "old-home-entry";
const MACHINE = {
  id: "s1",
  label: "scratch macOS machine",
  command: "tart stop inf-scratch",
  at: 1_793_750_000_000,
};
const SIMULATOR = {
  id: "s2",
  label: "booted iPhone simulator",
  command: "xcrun simctl shutdown 5A1C2E9F",
  at: 1_793_750_100_000,
};
const REPORT: LeftoversReport = {
  stops: [{ label: MACHINE.label, outcome: "timed-out" }],
  programs: [],
  holders: "checked",
  keptInFile: true,
};

/** A close here that could not stop the scratch machine, kept in the task's folder. */
function closeKept(taskFolder: string, stop = MACHINE): void {
  keepLeftovers(taskFolder, [{ stop, outcome: { label: stop.label, outcome: "timed-out" } }], []);
}

/** A record with one finished task and its close report saved for this computer. */
function recordWithReport(dir: string) {
  const db = openDatabase(dir);
  const tasks = new TaskService({ db });
  seedTask(tasks, { id: TASK, title: "Try the app on a scratch machine", status: "cancelled" });
  noteLeftovers(tasks, TASK, REPORT);
  // An older report without computer provenance is never guessed onto a computer.
  tasks.note(TASK, "An older close report", { news: true, data: { leftoverPrograms: REPORT } });
  return { db, tasks };
}

const named = (tasks: TaskService, computer: string | null) =>
  recordedPressureLeftovers(tasks, computer).map((left) => left.report.stops.map((s) => s.label));

function listHere(workDir: string): LeftBehindHere {
  return new LeftBehindHere({
    tasksDir: join(workDir, "tasks"),
    firstMateLeftDir: join(workDir, FIRST_MATE_LEFT_DIR),
    closed: () => false,
    runs: () => [],
    runStop: async (stop) => ({ label: stop.label, outcome: "ran" }),
  });
}

describe("the close reports of a first mate's move", () => {
  it("are named under the entry the old home made for itself, and its own again when the move does not finish", () => {
    const { db, tasks } = recordWithReport(scratchDir("infinitary-leftovers-move-reports-"));
    try {
      expect(named(tasks, null)).toEqual([[MACHINE.label]]);
      expect(tasks.moveLeftoverNotes(null, OLD_HOME)).toBe(1);
      expect(named(tasks, null)).toEqual([]);
      expect(named(tasks, OLD_HOME)).toEqual([[MACHINE.label]]);
      expect(tasks.moveLeftoverNotes(OLD_HOME, null)).toBe(1);
      expect(named(tasks, null)).toEqual([[MACHINE.label]]);
      expect(named(tasks, OLD_HOME)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("what a moved first mate's closes could not stop", () => {
  function leftHome() {
    const userData = scratchDir("infinitary-leftovers-move-");
    const aside = join(userData, MOVED_AWAY_DIR, "move-1");
    const workDir = join(userData, "work");
    const task = join(aside, "crewmates", TASK);
    closeKept(task);
    return { aside, workDir, task };
  }

  it("goes to the old computer's work, which lists it as its own until a cleanup look clears it", async () => {
    const { aside, workDir, task } = leftHome();
    await expect(takeStopsLeftHere(aside, workDir, () => {})).resolves.toEqual([TASK]);
    expect(existsSync(join(task, KEPT_LEFTOVERS_FILE))).toBe(false);
    expect(existsSync(join(aside, "crewmates", KEPT_INDEX_DIR, TASK))).toBe(false);

    const here = listHere(workDir);
    // The work never ran the task, yet lists what its first mate left here.
    const listed = await here.list({ commands: true });
    expect(listed.stops).toEqual([
      {
        task: TASK,
        id: "s1",
        label: MACHINE.label,
        outcome: "timed-out",
        command: MACHINE.command,
      },
    ]);
    expect(listed.kept).toEqual([TASK]);

    const folder = join(workDir, FIRST_MATE_LEFT_DIR, TASK);
    await expect(here.rerun(TASK, "s1")).resolves.toMatchObject({ outcome: "ran" });
    // Cleared: the task's folder goes, and the list keeps nothing for it.
    expect(existsSync(folder)).toBe(false);
    expect(await here.list()).toMatchObject({ stops: [], kept: [] });
  });

  it("goes after what the work already keeps for the task, each stop keeping its own id", async () => {
    const { aside, workDir } = leftHome();
    const there = join(workDir, FIRST_MATE_LEFT_DIR, TASK);
    closeKept(there, SIMULATOR);
    closeKept(there, MACHINE);
    await takeStopsLeftHere(aside, workDir, () => {});
    expect(readKept(there).stops.map((stop) => [stop.id, stop.label])).toEqual([
      ["s2", SIMULATOR.label],
      ["s1", MACHINE.label],
      ["s3", MACHINE.label],
    ]);
    const here = listHere(workDir);
    await expect(here.drop(TASK, "s3")).resolves.toEqual({ label: MACHINE.label });
    // A folder that still keeps something stays.
    expect(readKept(there).stops.map((stop) => stop.id)).toEqual(["s2", "s1"]);
  });

  it("is refused to a cleanup look for a task neither the work nor its first mate left anything for", async () => {
    const { workDir } = leftHome();
    await expect(listHere(workDir).rerun(TASK, "s1")).resolves.toMatchObject({
      refused: "refused",
    });
  });

  it("becomes the first mate's own again when it comes back to that computer", async () => {
    const { aside, workDir } = leftHome();
    await takeStopsLeftHere(aside, workDir, () => {});
    const homeData = scratchDir("infinitary-leftovers-back-");
    const own = join(homeData, "crewmates", TASK);
    closeKept(own, SIMULATOR);
    const journal = new HandOverJournal([], () => {}, join(homeData, "made-since"));
    await expect(bringFirstMateLeft(workDir, homeData, journal)).resolves.toEqual([TASK]);
    expect(readKept(own).stops.map((stop) => [stop.id, stop.label])).toEqual([
      ["s2", SIMULATOR.label],
      ["s1", MACHINE.label],
    ]);
    expect(existsSync(join(homeData, "crewmates", KEPT_INDEX_DIR, TASK))).toBe(true);
  });
});

describe("what an old home's closes could not stop, in a takeover", () => {
  function laidOut() {
    const files = scratchDir("infinitary-leftovers-takeover-");
    const { db } = recordWithReport(files);
    db.close();
    const task = join(files, "crewmates", TASK);
    mkdirSync(task, { recursive: true });
    writeFileSync(join(task, "transcript.jsonl"), '{"line":1}\n');
    closeKept(task);
    const paths = [
      "firstmate.db",
      `crewmates/${TASK}/transcript.jsonl`,
      `crewmates/${TASK}/${KEPT_LEFTOVERS_FILE}`,
      `crewmates/${KEPT_INDEX_DIR}/${TASK}`,
    ];
    for (const path of paths) expect(existsSync(join(files, ...path.split("/")))).toBe(true);
    return { files, paths, task };
  }

  it("stays off the new home's record, its reports named under the old home's way back", async () => {
    const { files, paths, task } = laidOut();
    const next = await takeOverKept(files, paths, { computer: OLD_HOME, name: "MacBook Pro" });
    expect(next.sort()).toEqual([`crewmates/${TASK}/transcript.jsonl`, "firstmate.db"]);
    expect(existsSync(join(task, KEPT_LEFTOVERS_FILE))).toBe(false);
    expect(readFileSync(join(task, "transcript.jsonl"), "utf8")).toBe('{"line":1}\n');
    const db = openDatabase(files);
    try {
      const tasks = new TaskService({ db });
      expect(named(tasks, null)).toEqual([]);
      expect(named(tasks, OLD_HOME)).toEqual([[MACHINE.label]]);
    } finally {
      db.close();
    }
  });

  it("leaves the notices with no way back to name the old home by", async () => {
    const { files, paths } = laidOut();
    await takeOverKept(files, paths, { computer: null, name: "MacBook Pro" });
    const db = openDatabase(files);
    try {
      const tasks = new TaskService({ db });
      expect(named(tasks, null)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("two lists of one task's leftovers", () => {
  it("keep every stop, giving one whose id is taken the next free one", () => {
    const stop = (id: string) => ({ ...MACHINE, id, outcome: "failed" as const });
    expect(
      mergeKept(
        { stops: [stop("s1"), stop("s3")], programs: [] },
        { stops: [stop("s1"), stop("s2"), stop("s3")], programs: [] },
      ).stops.map((each) => each.id),
    ).toEqual(["s1", "s3", "s2", "s4", "s5"]);
  });
});
