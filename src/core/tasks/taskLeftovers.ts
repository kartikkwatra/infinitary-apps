import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileSizeWords } from "@shared/attachments";
import type { UnremovedMounts } from "@shared/folderMounts";
import { type Said, said } from "@shared/i18n/said";
import { folderMounts } from "../folderMounts";
import { CAPTAIN_WORDS_FILE, CAPTAIN_WORDS_NEXT_FILE } from "../paths";
import { lstat, mkdir, readdir } from "../plainFs";
import { makeWritable, removeUnlocking, renameUnlocking } from "../removePastRefusals";
import { STOPS_LEFT_WITH_FILE } from "./stopsLeftWith";
import {
  OLDER_TEMP_MARKER_NAME,
  ownedTempUnsafe,
  TEMP_DIR_NAME,
  TEMP_MARKER_NAME,
} from "./taskTemp";

/**
 * What the app keeps in a task's folder for itself, never removed here:
 * the session record (D2), the host's copies of card pictures, card body
 * files, the source cards a brief named, a placed conversation's state,
 * panel captures, what its close could not stop (`leftovers.json`,
 * docs/leftover-programs.md) and the record of a container still standing,
 * which goes with that container and can name the only copy of the task's
 * work (`environment.json`, docs/worker-environments.md). Everything else in the folder is the crewmate's.
 */
export const APP_KEPT_PARTS: ReadonlySet<string> = new Set([
  "sessions",
  "cards",
  "card-bodies",
  "source-cards",
  "placed",
  "captures",
  "leftovers.json",
  "environment.json",
]);

/**
 * What the app itself derives in a task's folder and never keeps past the
 * week, whatever the person chose: the completions journal its follower
 * reads (with SQLite's sidecars), the task browser's last page, the
 * registered stops and those set aside for a home taken over from, and the captain's words the merge question last read
 * (with the file their next words are written to).
 * Nobody reads them as working files.
 */
export const NEVER_KEPT_PARTS: ReadonlySet<string> = new Set([
  "completions.sqlite",
  "completions.sqlite-wal",
  "completions.sqlite-shm",
  "browser.json",
  "stops.json",
  STOPS_LEFT_WITH_FILE,
  CAPTAIN_WORDS_FILE,
  CAPTAIN_WORDS_NEXT_FILE,
]);

/** `mounts`: why some of a task's leftovers stay for now, when any do. */
export type Leftovers = { names: string[]; mounts?: UnremovedMounts };

/**
 * The names in a task's folder that are leftovers, sorted: everything but
 * the parts the app keeps and those something is mounted in, so neither a
 * move nor a recursive delete ever enters a mounted disk. `mounts` is why
 * the latter stay, but for a provisioned temporary folder, which the
 * close-time pass retries and says itself. None when the folder is missing
 * or is itself a link.
 */
export async function leftoverNames(
  folder: string,
  keptParts: ReadonlySet<string>,
): Promise<Leftovers> {
  const stat = await lstat(folder).catch(() => undefined);
  if (!stat?.isDirectory()) return { names: [] };
  const found = (await readdir(folder)).filter((name) => !keptParts.has(name)).sort();
  if (found.length === 0 || (await folderMounts(folder)) === "none") return { names: found };
  const ownTemp = new Set(
    (await ownedTempUnsafe(folder))
      ? [TEMP_DIR_NAME, TEMP_MARKER_NAME, OLDER_TEMP_MARKER_NAME]
      : [],
  );
  const names: string[] = [];
  let mounts: UnremovedMounts | undefined;
  for (const name of found) {
    if (ownTemp.has(name)) continue;
    const held = await folderMounts(join(folder, name), folder);
    if (held === "none") names.push(name);
    else if (mounts !== "mounted") mounts = held;
  }
  return { names, ...(mounts ? { mounts } : {}) };
}

/**
 * Moves these names out of the folder, one rename apiece, into one folder
 * in the trash and deletes it in the background; a name that cannot be
 * moved is removed in place, and what in it refuses is thrown once the rest
 * of it is gone. Answers their bytes, links counted as links.
 */
export async function trashParts(
  folder: string,
  names: readonly string[],
  trashDir: string,
  taskId: string,
  deleteInBackground: (dir: string) => void,
): Promise<number> {
  if (names.length === 0) return 0;
  let bytes = 0;
  for (const name of names) bytes += await sizeOf(join(folder, name));
  // A name leaves a folder only while that folder can be written.
  await makeWritable(folder);
  const aside = join(trashDir, `${taskId}-files-${randomUUID().slice(0, 8)}`);
  const movable = await mkdir(aside, { recursive: true }).then(
    () => true,
    () => false,
  );
  for (const name of names) {
    const from = join(folder, name);
    const moved =
      movable &&
      (await renameUnlocking(from, join(aside, name)).then(
        () => true,
        () => false,
      ));
    if (moved) continue;
    const refusals = await removeUnlocking(from);
    if (refusals.length > 0) throw refusals[0];
  }
  if (movable) deleteInBackground(aside);
  return bytes;
}

/** Removes only leftovers, never following a link, through the folder's own writer. */
export async function removeTaskLeftovers(
  folder: string,
  trashDir: string,
  taskId: string,
  keptParts: ReadonlySet<string>,
  deleteInBackground: (dir: string) => void,
): Promise<{ removedFiles: string[]; bytes: number; mounts?: UnremovedMounts }> {
  const { names, ...stays } = await leftoverNames(folder, keptParts);
  const bytes = await trashParts(folder, names, trashDir, taskId, deleteInBackground);
  return { removedFiles: names, bytes, ...stays };
}

/** The bytes under a path, its links counted as links and never followed. */
export async function sizeOf(path: string): Promise<number> {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  const entries = await readdir(path).catch(() => [] as string[]);
  for (const entry of entries) total += await sizeOf(join(path, entry));
  return total;
}

/**
 * "leftover files removed: the evidence folder and 2 other things its
 * crewmate left, 1.4 GB", as a fact the record words in the reader's language.
 */
export function removedSaid(names: readonly string[], bytes: number): Said {
  const others = names.filter((name) => name !== "evidence").length;
  const size = fileSizeWords(bytes);
  if (!names.includes("evidence"))
    return said("recordNoteTaskLeftoversRemoved", { count: others, size });
  return others > 0
    ? said("recordNoteTaskLeftoversRemovedEvidenceAnd", { count: others, size })
    : said("recordNoteTaskLeftoversRemovedEvidence", { size });
}
