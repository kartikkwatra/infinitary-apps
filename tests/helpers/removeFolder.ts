import { existsSync, rmSync } from "node:fs";

/** A program that keeps making and removing files would otherwise hold the removal forever. */
const QUIET_STOP_LIMIT = 1_000;

/**
 * Removes `dir` and all it holds, or throws why it cannot.
 *
 * On Linux one `rmSync` can return with most of the folder still there: as it
 * meets a file another program took away first, such as git's own lock as its
 * upkeep ends, the C++ library under Node answers ENOENT and Node reads that
 * as the whole folder being gone. The rest is removed by asking again.
 */
export function removeFolder(dir: string): void {
  for (let stops = 0; stops < QUIET_STOP_LIMIT; stops++) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    if (!existsSync(dir)) return;
  }
  throw new Error(`${dir} is still there after ${QUIET_STOP_LIMIT} removals that reported nothing`);
}
