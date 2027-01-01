import {
  INBOX_ATTEMPT_MAX,
  INBOX_PENDING_LIMIT,
  type InboxRow,
  type InboxStore,
} from "../storage/inboxStore";
import { isStandingNotice } from "./standingNotices";
import { oneRequestOfRows } from "./wakes";

/**
 * The one owner of which rows of a task's lane are due and which of them one delivery takes
 * (docs/inbox.md): the limit is applied after every rule that says which rows may go, never while
 * the lane is read, so rows that start no turn cannot hide one that does.
 */
export function dueLaneRows(
  inbox: Pick<InboxStore, "pending">,
  taskId: string,
  now: number,
): InboxRow[] {
  return inbox.pending(taskId, now, { maxAttempts: INBOX_ATTEMPT_MAX });
}

/**
 * The rows of `rows` one prompt or steer takes, in their order: first the rows that may start a
 * turn, up to the limit, the pictures one model request takes and `room`'s bytes, then as many
 * standing notices as still fit. Each sort goes as a prefix of its own order, so what is left
 * stays due behind what it follows.
 */
export function oneDelivery(
  rows: readonly InboxRow[],
  room?: { bytes: number; of: (row: InboxRow) => number },
): InboxRow[] {
  const goes = new Set<InboxRow>();
  let bytes = 0;
  const take = (sort: readonly InboxRow[]) => {
    for (const row of sort) {
      if (goes.size >= INBOX_PENDING_LIMIT) return;
      const more = room?.of(row) ?? 0;
      // The first row always goes: one too long for any frame is refused there and set aside.
      if (room && goes.size > 0 && bytes + more > room.bytes) return;
      bytes += more;
      goes.add(row);
    }
  };
  take(oneRequestOfRows(rows.filter((row) => !isStandingNotice(row))));
  take(rows.filter(isStandingNotice));
  return rows.filter((row) => goes.has(row));
}

/** The row a prompt too long for its computer's link leaves behind next: its last notice, or with none its last row. */
export function leavesFirst(rows: readonly InboxRow[]): InboxRow | undefined {
  return rows.findLast(isStandingNotice) ?? rows.at(-1);
}
