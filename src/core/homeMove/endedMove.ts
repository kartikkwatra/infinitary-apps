import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type HomeMoveProgress, homeMoveProgressSchema } from "@shared/homeMove";
import { writePrivate } from "../devices/identity";
import { readFile, rm } from "../plainFs";

/**
 * The last line of a move that failed after the first mate stopped. The app
 * starts again right after it says that line, so the window that heard it is
 * gone, and only this says where the other computer keeps what was written.
 */
const ENDED_FILE = "ended.json";

export function keepEnded(stagingDir: string, ended: HomeMoveProgress): void {
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  writePrivate(join(stagingDir, ENDED_FILE), `${JSON.stringify(ended)}\n`);
}

/** That line, or null; it goes from the disk with this read, so one run of the app shows it. */
export async function takeEnded(stagingDir: string): Promise<HomeMoveProgress | null> {
  const file = join(stagingDir, ENDED_FILE);
  try {
    return homeMoveProgressSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return null;
  } finally {
    await rm(file, { force: true }).catch(() => {});
  }
}
