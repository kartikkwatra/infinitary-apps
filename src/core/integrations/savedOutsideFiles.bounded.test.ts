import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { expect, it } from "vitest";
import { outsidePlaces } from "../../../tests/helpers/outsidePlaces";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor, crewmateTempDir } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { OutsideReads, type PlacedOutsideVisit, READ_HOUR_MS, SavedOutsideData } from ".";
import { outsideReadsFile } from "./outsideReads";

/**
 * INF-17555, over every case of two due files: "the file is tried again
 * later", and a task whose computer is no longer listed is not read again
 * "for a saved file nobody can remove". So a due file leaves the list
 * exactly when no place still holds it, or only a computer off the list can.
 */

const DAY = 24 * 60 * 60 * 1000;
const READ_AT = Date.UTC(2026, 8, 20, 16, 5);
const INVOICE = "0123456789abcdef-invoice-2214.pdf";
const SHOOT = "fedcba9876543210-shoot.pdf";
const RECENT = "00112233445566aa-contract.pdf";
const SUBSETS = [[], [INVOICE], [SHOOT], [INVOICE, SHOOT]];

type Place = { name: string; answer?: PlacedOutsideVisit; stays: string[]; asked: boolean };
const PLACES: Place[] = [
  ...SUBSETS.map((stays) => ({ name: "on this computer", stays, asked: true })),
  ...(["changed", "unchanged", "waiting"] as const).flatMap((visit) =>
    SUBSETS.map((stays) => ({
      name: `there, ${visit}`,
      answer: stays.length > 0 ? { visit, stays } : visit,
      stays,
      asked: true,
    })),
  ),
  { name: "off the list", answer: "gone", stays: [], asked: true },
  ...(["reach", "update"] as const).map((until) => ({
    name: `there, waiting for ${until}`,
    answer: { computer: "Kun's Mac mini", until },
    stays: [],
    asked: false,
  })),
];

it("keeps a due file listed for the next sweep exactly while a place that can be reached may hold it", async () => {
  const wrong: unknown[] = [];
  // One database for every case, each with a task of its own: opening one runs every migration.
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
  let cases = 0;
  for (const place of PLACES)
    for (const wordsDue of [true, false]) {
      cases += 1;
      const taskId = `task-${cases}`;
      const paths = appPathsFor(join(scratchDir("fm-outside-files-"), "userData"));
      seedTask(tasks, {
        id: taskId,
        title: "File the invoice",
        status: "idle",
        ...(place.answer ? { deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b" } : {}),
      });
      const now = READ_AT + 31 * DAY;
      const reads = new OutsideReads(paths.integrationsDir);
      const handover = join(crewmateTempDir(paths, taskId), HANDOVER_IN_DIR_NAME);
      mkdirSync(handover, { recursive: true });
      for (const file of place.answer ? [] : [INVOICE, SHOOT, RECENT]) {
        // Stands in on every system for a file another program holds open: a folder with something in it is not removed.
        if (place.stays.includes(file))
          mkdirSync(join(handover, file, "held"), { recursive: true });
        else writeFileSync(join(handover, file), "made-up bytes");
      }
      for (const file of [INVOICE, SHOOT, RECENT])
        reads.saved(taskId, file, GOOGLE_DATA_FENCE, file === RECENT ? now - DAY : READ_AT);
      if (wordsDue) reads.note(taskId, READ_AT, GOOGLE_DATA_FENCE);
      const saved = new SavedOutsideData({
        paths,
        reads,
        task: (id) => tasks.get(id),
        tasks: () => tasks.list(),
        openTasks: () => tasks.liveOrClosedSinceIds(Number.POSITIVE_INFINITY),
        kept: () => [{ label: GOOGLE_DATA_FENCE, ...GOOGLE_DATA_KEPT }],
        legacy: () => [],
        claudeConfigDirs: () => [],
        firstmateClaudeSessions: () => [],
        conversations: { busy: () => false, release: async () => true, held: () => false },
        placed: async () => place.answer ?? "gone",
        places: outsidePlaces(),
        now: () => now,
        log: () => {},
      });
      await saved.sweep();
      const listed = reads.filesOf(taskId).map((entry) => entry.file);
      const expected = [INVOICE, SHOOT, RECENT].filter(
        (file) => file === RECENT || !place.asked || place.stays.includes(file),
      );
      if (JSON.stringify(listed) !== JSON.stringify(expected))
        wrong.push({ place: place.name, stays: place.stays, wordsDue, listed, expected });
    }
  expect(wrong).toEqual([]);
  expect(cases).toBe(38);
});

/** INF-20701: a ledger previously followed old copies separately from the live task. */
it("ignores old-copy readers without discarding a live task's due hours or files", () => {
  const root = scratchDir("infinitary-outside-reads-");
  const task = "task-lena";
  const old = `${task}@${READ_AT + DAY}`;
  const hour = Math.floor(READ_AT / READ_HOUR_MS);
  const attachment = { file: INVOICE, label: GOOGLE_DATA_FENCE, at: READ_AT };
  writeFileSync(
    outsideReadsFile(root),
    JSON.stringify({
      deleteBefore: null,
      left: [old],
      hours: { [task]: [hour], [old]: [0, hour] },
      files: { [task]: [attachment], [old]: [attachment] },
    }),
  );

  const reads = new OutsideReads(root);
  expect(reads.due(READ_AT + 31 * DAY)).toEqual([task]);
  expect(reads.filesOf(task)).toEqual([attachment]);

  reads.setDeleteBefore(READ_AT + DAY, GOOGLE_DATA_FENCE);
  const reopened = new OutsideReads(root);
  expect(reopened.deleteBefore(GOOGLE_DATA_FENCE)).toBe(READ_AT + DAY);
  expect(reopened.due(READ_AT + 31 * DAY)).toEqual([task]);
  expect(reopened.filesOf(task)).toEqual([attachment]);
});
