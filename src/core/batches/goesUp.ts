import type { BatchChange, BatchGoesUp, BatchRecord } from "@shared/batches";

/**
 * Whether the combine `up` asked for still answers the record as it is now: Try again and a
 * send-back while their batch is held at the version they answered, and a closed batch's
 * changes while no batch is open. One that no longer does, such as a held batch whose checks
 * passed on a rerun meanwhile, or a batch Start now formed, has nothing left to combine.
 */
export function goesUpStands(record: BatchRecord, up: BatchGoesUp): boolean {
  const { open } = record;
  if (up.join === "line") return !open;
  return open?.branch === up.branch && open.hold?.head === up.head;
}

/** The record once what went up is carried out, or no longer stands. */
export function wentUp({ goesUp: _goesUp, ...record }: BatchRecord): BatchRecord {
  return record;
}

/**
 * The changes a closed batch's combine leaves waiting in line: while the captain paused new
 * batches, every one but that batch's own, which are named to the combine and never saved out
 * of the line, so whoever reads the record meanwhile still finds them waiting.
 */
export function heldBackFor(record: BatchRecord, up: BatchGoesUp): BatchChange[] {
  if (up.join !== "line" || !record.paused) return [];
  const own = new Set(up.members ?? []);
  return record.line.filter((change) => !own.has(change.taskId));
}
