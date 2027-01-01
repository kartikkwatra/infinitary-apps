import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { readdir, rm } from "../plainFs";

const REMOVED_BEFORE_PAUSE = 200;

/**
 * Removes a folder of any size one file after another off this thread, where
 * Node's own recursive removal queues every file of a folder at once and
 * leaves the process's other reads and writes waiting behind them. The short
 * pauses hold no process open: one that ends meanwhile leaves the rest, which
 * the next start of the side that was removing takes: the computer that keeps
 * a copy, or the home's stream.
 */
export async function removeTree(dir: string): Promise<void> {
  let removed = 0;
  const empty = async (folder: string): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const abs = join(folder, entry.name);
      if (entry.isDirectory()) await empty(abs);
      else await rm(abs, { force: true });
      if (++removed % REMOVED_BEFORE_PAUSE === 0) await pause(1, undefined, { ref: false });
    }
    await rm(folder, { recursive: true, force: true });
  };
  await empty(dir);
}

/** Removes files as `removeTree` does; one that will not go stops none of the rest, and the first such failure is thrown at the end. */
export async function removeFiles(files: readonly string[]): Promise<void> {
  const failures: unknown[] = [];
  let removed = 0;
  for (const file of files) {
    await rm(file, { force: true }).catch((error: unknown) => failures.push(error));
    if (++removed % REMOVED_BEFORE_PAUSE === 0) await pause(1, undefined, { ref: false });
  }
  if (failures.length) throw failures[0];
}
