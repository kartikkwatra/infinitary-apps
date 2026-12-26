import type { Dirent } from "node:fs";
import { join } from "node:path";
import { removeCrewSignIns } from "../antigravity/antigravityHomes";
import { readdir } from "../plainFs";
import { MOVED_AWAY_DIR } from "./record";

/** One task's folder a move, join or takeover set aside: a copy no run opens where it is. */
export type SetAsideTask = {
  taskId: string;
  dir: string;
  /** Its place under `moved-away/`, by `/`, the same on every system. */
  at: string;
};

/**
 * Where a move's folder under `moved-away/` holds task folders: the first
 * mate's own (`setAsideRecord`), those made again before a move was undone
 * (`restoreAside`), the copy that gave way where both sides held one
 * (`handOverWork`), and what the work service held beside them
 * (`setWorkAside`), whole folders of tasks the record does not know included.
 */
const TASK_PARENTS = [
  ["crewmates"],
  ["made-since", "crewmates"],
  ["handed-over", "crewmates"],
  ["work", "tasks"],
] as const;

/** The real folders in `dir`; a link is none, since what it leads to was never set aside. */
export async function foldersIn(dir: string): Promise<string[]> {
  const entries: Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** Every task folder set aside on this computer, under its main data folder. */
export async function setAsideTasks(homeData: string): Promise<SetAsideTask[]> {
  const away = join(homeData, MOVED_AWAY_DIR);
  const found: SetAsideTask[] = [];
  for (const move of await foldersIn(away))
    for (const parents of TASK_PARENTS) {
      let parent = join(away, move);
      let real = true;
      for (const name of parents) {
        real &&= (await foldersIn(parent)).includes(name);
        parent = join(parent, name);
      }
      if (!real) continue;
      for (const taskId of await foldersIn(parent))
        found.push({
          taskId,
          dir: join(parent, taskId),
          at: [move, ...parents, taskId].join("/"),
        });
    }
  return found;
}

/**
 * Removes the Antigravity sign-in from every set-aside task folder, an open
 * task's too: no run opens the folder where it is, and one a move puts back
 * makes its link anew when its task runs.
 */
export async function removeSetAsideSignIns(homeData: string): Promise<void> {
  for (const { dir } of await setAsideTasks(homeData))
    await removeCrewSignIns(join(dir, "sessions"));
}
