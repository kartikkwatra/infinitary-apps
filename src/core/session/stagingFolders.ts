import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * The folder beside a session's record that holds every session's staged
 * skills: one folder per session under it, `staged/<id>`.
 */
export const STAGED_FOLDER = "staged";

/**
 * What earlier versions staged straight into the record folder, shared by
 * every session of the task; nothing reads them now.
 */
export const SHARED_STAGING: readonly string[] = [
  "project-skills",
  "personal-skills",
  "runbook-files",
  "runbook-skills",
];

/** The staging folders an open session of this process holds, by path. */
const held = new Set<string>();

export type StagingFolder = { dir: string; release: () => void };

/**
 * A folder of its own, beside the session's record, for what a coding
 * session stages for its model - its skills, linked or written. Every
 * session of a task records into the same folder, and two of them can be
 * open at once: staged into one shared folder, each rebuilt it from nothing
 * under the other, and an attach failed on a folder the other had just made
 * (INF-2054).
 * With `conversation`, the id its record keeps, the folder is named after it,
 * so the path in the model's instructions reads the same each time that
 * conversation opens. While another open session still holds that folder the
 * claim takes a new name instead: a changed path costs the model its earlier
 * reasoning at most, a shared folder its skills.
 * The session holds its folder until it releases it at its end; each claim
 * removes the folders no open session holds - a session that ended, or an
 * app that stopped - and the shared ones earlier versions left. One process
 * at a time works from a data folder (the app's single-instance lock, a work
 * computer's running lock), so what it holds is every folder in use.
 */
export async function claimStagingFolder(
  recordDir: string,
  conversation?: string,
): Promise<StagingFolder> {
  const root = join(recordDir, STAGED_FOLDER);
  // The id is read from a file, so only one that is a plain name becomes a path.
  const own =
    conversation && /^[\w-]{1,64}$/.test(conversation) ? join(root, conversation) : undefined;
  const dir = own && !held.has(own) ? own : join(root, randomUUID());
  // Held before the first wait, so two claims of one conversation never take one folder.
  held.add(dir);
  // What an earlier opening staged under this name goes, as every ended session's does.
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await removeStaging(recordDir);
  let released = false;
  return {
    dir,
    release: () => {
      // A second release must not let go of the claim a later opening made of this name.
      if (released) return;
      released = true;
      held.delete(dir);
    },
  };
}

/** Whether a name at the top of a record folder is staged skills rather than the record. */
export function isStaging(top: string): boolean {
  return top === STAGED_FOLDER || SHARED_STAGING.includes(top);
}

/**
 * Removes the staged skills in a record folder that no open session of this
 * process holds, and the shared ones earlier versions left. Nothing reads
 * staged skills once their session ended, so a closed task's go at its
 * week-long pass on every computer, and a home's copy of a work computer's
 * record keeps none (#1997). Links are removed, never followed. A folder
 * that is not removed now is removed by a later call.
 */
export async function removeStaging(recordDir: string): Promise<void> {
  const root = join(recordDir, STAGED_FOLDER);
  const names = await readdir(root).catch(() => []);
  await Promise.all(
    [
      ...names.map((name) => join(root, name)).filter((path) => !held.has(path)),
      ...SHARED_STAGING.map((name) => join(recordDir, name)),
    ].map((path) => rm(path, { recursive: true, force: true }).catch(() => {})),
  );
}
