import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import { OutsideReads } from "../integrations/outsideReads";
import { appPathsFor } from "../paths";
import { removeUnlocking } from "../removePastRefusals";
import { openInMemoryDatabase } from "../storage/db";
import { HANDOVER_IN_DIR_NAME } from "./handoverFiles";
import { tempRemovalOf } from "./homeTaskFiles";
import { KeptWorkingFiles } from "./keptWorkingFiles";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";
import {
  provisionTaskTemp,
  TaskTempFiles,
  TEMP_DIR_NAME,
  TEMP_MARKER_NAME,
  type TempRemoval,
} from "./taskTemp";

/**
 * INF-23318, the captain's pick "remove a closed task's temporary folder on
 * every computer it worked on" (docs/task-retention.md, "A task's temporary
 * folder"), for a task that ended on a computer that runs work:
 *
 * 1. Once every computer can finish, no folder the app marked is left on
 *    either one, and a folder it did not mark stays as it was.
 * 2. While one is left anywhere, the timeline never says they went; the next
 *    pass tries again.
 * 3. While the person keeps working files longer, each folder moves apart on
 *    its own computer instead, and a file from outside is never kept.
 *
 * Every case runs the home's real pass and the other computer's real
 * `PlacedTasks` over scratch folders on both sides.
 */

const TASK = "moved";
const COMPUTER = "mini";
const OUTSIDE = "734fcba385914d4c-invoice-2214.pdf";
const HERE_BYTES = 2700;
const THERE_BYTES = 72;

const HERE = ["none", "marked", "unmarked", "held"] as const;
const CASES = HERE.flatMap((here) =>
  (["none", "marked", "unmarked", "out of reach"] as const).flatMap((there) =>
    [false, true].flatMap((awayCopy) =>
      [false, true].flatMap((keeps) =>
        [false, true].flatMap((keepsThere) =>
          [false, true].map((outside) => ({ here, there, awayCopy, keeps, keepsThere, outside })),
        ),
      ),
    ),
  ),
);
type Case = (typeof CASES)[number];

function fill(temp: string, bytes: number, outside: boolean): void {
  mkdirSync(join(temp, HANDOVER_IN_DIR_NAME), { recursive: true });
  writeFileSync(join(temp, "download.zip"), "d".repeat(bytes));
  if (outside) writeFileSync(join(temp, HANDOVER_IN_DIR_NAME, OUTSIDE), "");
}

function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" });
}

function setup(asked: Case) {
  const paths = appPathsFor(scratchDir("infinitary-closed-temp-home-"));
  const dataThere = scratchDir("infinitary-closed-temp-there-");
  const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => 1_000, strict: true });
  const reads = new OutsideReads(paths.integrationsDir);
  const trash: Promise<unknown[]>[] = [];
  const deleteInBackground = (dir: string) => {
    const run = removeUnlocking(dir);
    trash.push(run);
    return run;
  };
  const keep = new KeptWorkingFiles({
    paths,
    tasks,
    length: () => (asked.keeps ? "30-days" : "week"),
    outside: reads,
    deleteInBackground,
    now: () => 2_000,
  });

  seedTask(tasks, { id: TASK, title: "moved", status: "cancelled", deviceId: COMPUTER });
  if (asked.outside) reads.saved(TASK, OUTSIDE, "Gmail", 1_000);
  const folderHere = join(paths.crewmatesDir, TASK);
  const tempHere = join(folderHere, TEMP_DIR_NAME);
  if (asked.here === "marked") provisionTaskTemp(folderHere);
  if (asked.here === "marked" || asked.here === "unmarked")
    fill(tempHere, HERE_BYTES, asked.outside);
  if (asked.here === "held") {
    // A file where the marked folder was: the pass cannot verify it, so it stays.
    provisionTaskTemp(folderHere);
    rmSync(tempHere, { recursive: true });
    writeFileSync(tempHere, "not a folder");
  }

  const worker = new PlacedTasks(dataThere);
  const tempThere = worker.folders(TASK).temp;
  if (asked.there !== "none") {
    const { root } = worker.ensure(TASK);
    if (asked.there === "unmarked") rmSync(join(root, TEMP_MARKER_NAME));
    fill(tempThere, THERE_BYTES, asked.outside);
  }

  let blocked = true;
  // A computer that runs work answers an order it finished the same again (`SessionHost`).
  let answered: TempRemoval | undefined;
  const temps = new TaskTempFiles({
    paths,
    tasks,
    deleteInBackground,
    now: () => 2_000,
    keep,
    keepsThere: () => asked.keepsThere,
    awayCopies: () => (asked.awayCopy && blocked ? [TASK] : []),
    removePlaced: async (record, keepIt) => {
      if (asked.there === "out of reach" && blocked)
        throw new Error("This task's computer is out of reach.");
      answered ??= tempRemovalOf(await worker.removeOwnedTemp(record.id, keepIt));
      return answered;
    },
  });
  return {
    tempHere,
    tempThere,
    keptHere: () => filesIn(paths.keptFilesDir),
    keptThere: () => filesIn(join(dataThere, "kept-files")),
    ledger: () => reads.filesOf(TASK).map(({ file }) => file),
    pass: async () => {
      await temps.sweep();
      await Promise.all(trash);
    },
    unblock: () => {
      blocked = false;
      if (asked.here !== "held") return;
      rmSync(tempHere);
      mkdirSync(tempHere);
      fill(tempHere, HERE_BYTES, asked.outside);
    },
    noted: (key: string) =>
      tasks.timeline(TASK).flatMap(({ data }) => (data?.[key] === undefined ? [] : [data])),
  };
}

const download = (files: string[]) => files.some((file) => file.endsWith("download.zip"));

describe("a closed task's temporary folders on both computers", () => {
  it.each(HERE)(
    "go, stay or wait by the rule in all 64 cases with the home folder %s",
    async (here) => {
      const cases = CASES.filter((asked) => asked.here === here);
      expect(cases).toHaveLength(64);
      for (const asked of cases) {
        const label = JSON.stringify(asked);
        const at = setup(asked);
        const waits = asked.here === "held" || asked.there === "out of reach" || asked.awayCopy;
        if (waits) {
          await at.pass();
          expect(at.noted("tempRemoved"), label).toEqual([]);
          expect(at.noted("tempKept"), label).toEqual([]);
          expect(at.noted("tempPending"), label).toHaveLength(1);
          at.unblock();
        }
        await at.pass();

        const markedHere = asked.here === "marked" || asked.here === "held";
        const markedThere = asked.there === "marked" || asked.there === "out of reach";
        expect(download(filesIn(at.tempHere)), label).toBe(asked.here === "unmarked");
        expect(download(filesIn(at.tempThere)), label).toBe(asked.there === "unmarked");
        if (asked.here !== "unmarked") expect(existsSync(at.tempHere), label).toBe(false);

        const keptHere = markedHere && asked.keeps;
        const keptThere = markedThere && asked.keeps && asked.keepsThere;
        expect(download(at.keptHere()), label).toBe(keptHere);
        expect(download(at.keptThere()), label).toBe(keptThere);
        for (const file of [...at.keptHere(), ...at.keptThere()])
          expect(file.endsWith(OUTSIDE), label).toBe(false);
        // The ledger lets go of a file from outside only once it cannot stand on that computer.
        if (asked.outside && asked.there === "unmarked")
          expect(at.ledger(), label).toEqual([OUTSIDE]);

        const kept = (keptHere ? HERE_BYTES : 0) + (keptThere ? THERE_BYTES : 0);
        const all = (markedHere ? HERE_BYTES : 0) + (markedThere ? THERE_BYTES : 0);
        const bytes = (key: string) => at.noted(key).map((data) => data.bytes);
        expect(bytes("tempKept"), label).toEqual(kept > 0 ? [kept] : []);
        expect(bytes("tempRemoved"), label).toEqual(all > kept ? [all - kept] : []);
      }
    },
    60_000,
  );
});
