import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { KEPT_FILES_LENGTHS, KEPT_FILES_MS, type KeptFilesLength } from "@shared/keptFiles";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { OutsideReads } from "../integrations/outsideReads";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { WorkspaceService } from "../workspace/workspaceService";
import { APP_KEPT_PARTS, ClosedTaskFiles } from "./closedTaskFiles";
import { HANDOVER_IN_DIR_NAME } from "./handoverFiles";
import { KeptWorkingFiles } from "./keptWorkingFiles";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";
import { provisionTaskTemp, TaskTempFiles, TEMP_DIR_NAME } from "./taskTemp";

/**
 * The three keep rules of INF-8658's approved plan (docs/task-retention.md,
 * "Keeping working files longer"), checked over seeded random histories of
 * closes, passing time and changed choices, each step running the real
 * passes over a scratch userData:
 *
 * 1. A closed task's working file is never deleted before its close plus
 *    the length the person had chosen at some pass since: a week at least
 *    for evidence; for the temporary folder, which goes at the close today,
 *    whenever the length at its close was longer than a week.
 * 2. A file the outside-data ledger names, and a long tool answer, goes at
 *    the close whatever the setting: after that close's pass it is in
 *    neither the task's folder nor the Kept working files folder.
 * 3. The app's own parts of a task folder never move, and the files the app
 *    derives (the goal names them) are never kept.
 */

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const SEED = 8658;
const CASES = 40;
const STEPS = 14;
/** The app's derived files, named as the plan names them rather than read from the code under test. */
const DERIVED = [
  "completions.sqlite",
  "completions.sqlite-wal",
  "completions.sqlite-shm",
  "browser.json",
  "stops.json",
  "stops-left-with.json",
];

function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % n;
  };
}

/** Every file under a folder, by its path inside it. */
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path).map((inner) => join(entry.name, inner)));
    else out.push(entry.name);
  }
  return out;
}

type Planted = {
  id: string;
  key: string;
  closedAt: number;
  /** The working file evidence/after-<id>.png, which rule 1 follows. */
  evidence: string;
  /** The temporary folder's download-<id>.zip, which rule 1 also follows; null without one. */
  temp: string | null;
  /** Once a pass ran at a time its close plus the chosen length had passed. */
  mayGo: boolean;
  /** The temporary folder may go: its close's pass read a week, today's behavior. */
  tempMayGo: boolean;
  /** What came from outside and the long answers, which rule 2 says go at the close. */
  closeGoes: string[];
};

async function runCase(seed: number): Promise<{ closes: number; kept: number; gone: number }> {
  const pick = random(seed);
  const paths = appPathsFor(scratchDir("infinitary-kept-rules-"));
  let now = 1000 * DAY;
  let length: KeptFilesLength = KEPT_FILES_LENGTHS[
    pick(KEPT_FILES_LENGTHS.length)
  ] as KeptFilesLength;
  const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => now, strict: true });
  const workspace = new WorkspaceService(paths, {
    pool: false,
    deleteTree: (dir) => rm(dir, { recursive: true, force: true }),
  });
  const reads = new OutsideReads(paths.integrationsDir);
  const deleteInBackground = (dir: string) => workspace.deleteInBackground(dir);
  const kept = new KeptWorkingFiles({
    paths,
    tasks,
    length: () => length,
    outside: reads,
    deleteInBackground,
    now: () => now,
  });
  const leftovers = new ClosedTaskFiles({
    paths,
    tasks,
    deleteInBackground,
    now: () => now,
    keep: kept,
  });
  const temps = new TaskTempFiles({ paths, tasks, deleteInBackground, now: () => now, keep: kept });
  const planted: Planted[] = [];
  let maxKept = 0;

  const close = () => {
    const id = `t-${planted.length}`;
    seedTask(tasks, { id, title: id, status: "idle" });
    const folder = join(paths.crewmatesDir, id);
    for (const part of APP_KEPT_PARTS) {
      mkdirSync(join(folder, part), { recursive: true });
      writeFileSync(join(folder, part, "app.txt"), part);
    }
    for (const part of DERIVED) if (pick(2) === 0) writeFileSync(join(folder, part), part);
    mkdirSync(join(folder, "evidence"), { recursive: true });
    writeFileSync(join(folder, "evidence", `after-${id}.png`), "x".repeat(1 + pick(4000)));
    if (pick(2) === 0) writeFileSync(join(folder, "scratch.log"), "s");
    const closeGoes: string[] = [];
    let tempFile: string | null = null;
    if (pick(3) > 0) {
      provisionTaskTemp(folder);
      const temp = join(folder, TEMP_DIR_NAME);
      tempFile = `download-${id}.zip`;
      writeFileSync(join(temp, tempFile), "d".repeat(pick(2000)));
      mkdirSync(join(temp, HANDOVER_IN_DIR_NAME), { recursive: true });
      writeFileSync(join(temp, HANDOVER_IN_DIR_NAME, `mine-${id}.txt`), "own");
      for (let n = pick(3); n > 0; n -= 1) {
        const name = `outside-${id}-${n}.csv`;
        writeFileSync(join(temp, HANDOVER_IN_DIR_NAME, name), "from outside");
        reads.saved(id, name, "Google Sheets", now);
        closeGoes.push(name);
      }
      if (pick(2) === 0) {
        mkdirSync(join(temp, "answers"), { recursive: true });
        writeFileSync(join(temp, "answers", `answer-${id}.txt`), "a long tool answer");
        closeGoes.push(`answer-${id}.txt`);
      }
    }
    tasks.close(id, { status: "dropped", reason: "cancelled", actor: "captain" });
    const record = tasks.get(id) as { key: string; closedAt: number };
    planted.push({
      id,
      key: record.key,
      closedAt: record.closedAt,
      evidence: `after-${id}.png`,
      temp: tempFile,
      mayGo: false,
      // The pass that follows in this same step reads this length.
      tempMayGo: length === "week",
      closeGoes,
    });
  };

  const passes = async () => {
    // What a pass at this moment may delete, under the choice it reads.
    const allowed = Math.max(KEPT_FILES_MS.week, KEPT_FILES_MS[length]);
    for (const task of planted) if (task.closedAt + allowed <= now) task.mayGo = true;
    await temps.sweep();
    await leftovers.sweep();
    await kept.sweep();
    await workspace.deletionsSettled();
  };

  const check = () => {
    const keptFiles = walk(paths.keptFilesDir);
    maxKept = Math.max(maxKept, keptFiles.length);
    for (const task of planted) {
      const inFolder = walk(join(paths.crewmatesDir, task.id));
      const present = (name: string) =>
        [...inFolder, ...keptFiles].some((file) => file.split("/").pop() === name);
      // Rule 1.
      if (!present(task.evidence))
        expect(task.mayGo, `${task.id} evidence went early (seed ${seed})`).toBe(true);
      if (task.temp && !present(task.temp))
        expect(
          task.mayGo || task.tempMayGo,
          `${task.id} temporary folder went early (seed ${seed})`,
        ).toBe(true);
      // Rule 2: gone from everywhere once its close's pass ran.
      for (const name of task.closeGoes)
        expect(present(name), `${task.id} still holds ${name} (seed ${seed})`).toBe(false);
      // Rule 3: the app's parts stay where they are, as they were.
      for (const part of APP_KEPT_PARTS)
        expect(readFileSync(join(paths.crewmatesDir, task.id, part, "app.txt"), "utf8")).toBe(part);
    }
    for (const file of keptFiles) {
      const top = file.split("/")[1] ?? "";
      // Rule 3: nothing the app keeps or derives is ever moved apart.
      expect(APP_KEPT_PARTS.has(top) || DERIVED.includes(top), `${file} (seed ${seed})`).toBe(
        false,
      );
    }
  };

  for (let step = 0; step < STEPS; step += 1) {
    const move = pick(10);
    if (move < 4) close();
    else if (move < 6)
      length = KEPT_FILES_LENGTHS[pick(KEPT_FILES_LENGTHS.length)] as KeptFilesLength;
    else now += [HOUR, DAY, 6 * DAY, 7 * DAY, 25 * DAY, 60 * DAY, 300 * DAY][pick(7)] as number;
    await passes();
    check();
  }
  const gone = planted.filter((task) => task.mayGo).length;
  return { closes: planted.length, kept: maxKept, gone };
}

describe("the keep rules over random histories", () => {
  it(`hold for ${CASES} seeded histories of closes, time and changed choices`, async () => {
    let closes = 0;
    let kept = 0;
    let gone = 0;
    for (let index = 0; index < CASES; index += 1) {
      const result = await runCase(SEED + index);
      closes += result.closes;
      kept += result.kept;
      gone += result.gone;
    }
    console.info(
      JSON.stringify({ intent: "INF-8658 keep rules", cases: CASES, closes, kept, gone }),
    );
    // The histories reach every rule: files were kept apart and files went.
    expect(kept).toBeGreaterThan(0);
    expect(gone).toBeGreaterThan(0);
  }, 120_000);
});
