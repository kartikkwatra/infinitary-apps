import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** How far a file may grow its worker before what its tests let go of is first collected. */
const FIRST_GROWTH_BYTES = 512 * 1024 ** 2;

/**
 * How far the JavaScript heap may grow after a collection before the next. The worker does not grow
 * while the heap fills what one freed, so counted by the worker alone, each round let more garbage
 * gather than the last.
 */
const HEAP_GROWTH_BYTES = 512 * 1024 ** 2;

/**
 * How far each collection lets the worker grow before the next. What one frees is used again but
 * stays with the process on Linux, so with 512 MiB more each time the long files passed 2 GB.
 */
const NEXT_GROWTH_BYTES = 64 * 1024 ** 2;

// Only a context made while the flag is on holds `gc`.
setFlagsFromString("--expose-gc");
/** Collects at once, on the caller's own turn. */
export const collect = runInNewContext("gc") as () => void;
setFlagsFromString("--no-expose-gc");

// Read as the module loads, before a test can fake either.
const nextTurn = setImmediate;
const { rss } = process.memoryUsage;

const heapUsed = () => getHeapStatistics().used_heap_size;

let limit = rss() + FIRST_GROWTH_BYTES;
let heapLimit = Number.POSITIVE_INFINITY;

/**
 * Once the worker has grown to its limit, collects what its tests let go of and takes the turn of the
 * event loop on which better-sqlite3 frees it. V8 does not count what SQLite holds, so left
 * alone it collects late; and a test that awaits only promises never takes that turn. A setup file
 * calls this after every test, and a long test between its cases
 * (docs/test-cohorts/long-tests-close-databases.md).
 */
export async function freeSpentMemory(): Promise<void> {
  if (rss() < limit && heapUsed() < heapLimit) return;
  collect();
  await new Promise<void>((resolve) => nextTurn(() => resolve()));
  limit = Math.max(limit, rss() + NEXT_GROWTH_BYTES);
  heapLimit = heapUsed() + HEAP_GROWTH_BYTES;
}
