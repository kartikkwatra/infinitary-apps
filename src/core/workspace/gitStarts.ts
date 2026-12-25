import { TurnStarts } from "../turnStarts";

/**
 * How long one turn of the main thread may spend starting the app's own
 * gits. A start holds the main thread about a millisecond on a Mac
 * (INF-15076), and a turn that started 156 at once held it 167 to 295 ms.
 * Two slices back to back, the turn that asked and the one right after it,
 * stay well inside the freeze recorder's 50 ms line with room for the work
 * around them.
 */
export const GIT_START_SLICE_MS = 8;

/** Every git the app starts, in the order asked and a few per turn of the main thread. */
export const gitStarts = new TurnStarts({ sliceMs: GIT_START_SLICE_MS });
