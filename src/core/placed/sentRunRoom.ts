import type { LoadDemand } from "@shared/load";

/**
 * What the runs sent to one of the person's own computers may still take
 * beyond what its reading shows, so another is sent beside them only into room
 * none of them is counted on to use (docs/heavy-runs.md, "Sharing that
 * computer's memory").
 */

/** A run on, or on its way to, that computer. */
export type RunThere = {
  /** What it was sent for: the processors asked and the memory it needs. */
  reserve: LoadDemand;
  /** The most memory it may use there. */
  ceilingBytes: number;
  /** When its command started; absent while its files are sent and set up. */
  startedAt?: number;
  /** The memory it was seen using, oldest first. */
  uses: readonly MemoryUse[];
};
export type MemoryUse = { at: number; bytes: number };

/**
 * The memory the run surely held when the reading was taken: the least seen
 * from the last look before it on. A later look alone could count memory the
 * reading does not lack yet.
 */
function heldAt(uses: readonly MemoryUse[], readAt: number): number {
  const before = uses.findLastIndex(({ at }) => at <= readAt);
  return before < 0 ? 0 : Math.min(...uses.slice(before).map(({ bytes }) => bytes));
}

/** `readAt` is when the reading of the computer began. */
export function stillToTake(runs: readonly RunThere[], readAt: number): LoadDemand {
  const taken = { cpu: 0, memoryBytes: 0 };
  for (const { reserve, ceilingBytes, startedAt, uses } of runs) {
    // From its start on, the reading's idle share counts what it uses.
    if (startedAt === undefined || startedAt > readAt) taken.cpu += reserve.cpu;
    const latest = uses.at(-1)?.bytes ?? 0;
    // Past what it was thought to need, only its ceiling says how far it goes.
    const memoryBytes = latest > reserve.memoryBytes ? ceilingBytes : reserve.memoryBytes;
    taken.memoryBytes += Math.max(0, memoryBytes - heldAt(uses, readAt));
  }
  return taken;
}
