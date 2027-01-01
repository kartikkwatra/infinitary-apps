import type { Card, CardThread } from "./cards.ts";
import type { TaskBoard, TaskBoardDelta, TaskDetail, TaskLinkView, TaskView } from "./tasks.ts";

/** How a reader keeps the board and a task's record up to date from the changes pushed to it, apart from the tasks' schemas (tasks.ts). */

/**
 * How many keys one exact-key lookup carries (`inf:tasks:keys`): a bound on
 * the request's size, well above the keys a window draws at once; a window
 * with more sends several.
 */
export const TASK_KEYS_PER_READ = 500;

/**
 * The board's canonical row order (creation, then id), which the core's
 * snapshot and a client's applied delta share so that the two are equal as
 * arrays, not only as sets.
 */
export function sortBoardTasks(tasks: readonly TaskView[]): TaskView[] {
  return [...tasks].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function linkKey(link: TaskLinkView): string {
  return `${link.fromId} ${link.toId} ${link.type}`;
}

export function sortBoardLinks(links: readonly TaskLinkView[]): TaskLinkView[] {
  return [...links].sort((a, b) => linkKey(a).localeCompare(linkKey(b)));
}

/**
 * Applies a delta to the board a client holds. Returns the board unchanged
 * when the delta is older than it (a stale push), the next board when the
 * delta's base is the board's seq, and null on a gap - the one signal to
 * resync from a fresh snapshot rather than guess.
 */
export function applyTaskBoardDelta(board: TaskBoard, delta: TaskBoardDelta): TaskBoard | null {
  if (delta.seq <= board.seq) return board;
  if (delta.baseSeq !== board.seq) return null;
  const rows = new Map(board.tasks.map((task) => [task.id, task]));
  for (const id of delta.removed) rows.delete(id);
  for (const task of delta.upserts) rows.set(task.id, task);
  const links = new Map(board.links.map((link) => [linkKey(link), link]));
  for (const link of delta.links.removed) links.delete(linkKey(link));
  for (const link of delta.links.added) links.set(linkKey(link), link);
  const next: TaskBoard = {
    seq: delta.seq,
    at: delta.at,
    projects: delta.projects,
    tasks: sortBoardTasks([...rows.values()]),
    links: sortBoardLinks([...links.values()]),
  };
  // A board read without its closed rows stays so: a row the delta brings
  // back, or takes off the whole board, is no longer one it left out.
  if (board.closedLeftOut) {
    const gone = new Set([...delta.removed, ...delta.upserts.map((task) => task.id)]);
    const done: Record<string, string[]> = {};
    for (const [projectId, ids] of Object.entries(board.closedLeftOut.done)) {
      const left = ids.filter((id) => !gone.has(id));
      if (left.length > 0) done[projectId] = left;
    }
    next.closedLeftOut = { done };
  }
  return next;
}

/**
 * Whether a board delta may move what the record of task `id` shows
 * (`tasks.detail`): it adds or changes the record's own row, a row the held
 * record names (its parts, the open work under finished parts, its parent,
 * blockers, the tasks it blocks, its wait, its basis, its replacement, the
 * build a review reads, and each task that wrote a line of its Activity) or
 * a row directly under the record or one of those parts; it adds or
 * removes one of the record's links; or it takes any row off the board. The
 * record's own row carries what other rows decide of it (blocked, waits,
 * its parts' counts and status, its replacement), so a change elsewhere
 * that moves the record moves that row too. With no record held yet, every
 * delta may.
 *
 * A busy computer pushes the board about once a second, almost always for
 * other tasks, and each rebuild of a long record holds the home's main
 * thread for tens of milliseconds. A row leaves the board rarely, and the
 * delta names it by id alone where the record may name it by key.
 */
export function boardDeltaMovesRecord(
  delta: TaskBoardDelta,
  id: string,
  held:
    | Pick<
        TaskDetail,
        | "blockedBy"
        | "blocks"
        | "parts"
        | "partsUnderFinished"
        | "parentId"
        | "replacedBy"
        | "reviewOf"
        | "waitChain"
        | "basis"
        | "activityLog"
      >
    | undefined,
): boolean {
  if (!held || delta.removed.length > 0) return true;
  // A record names some rows by key (blockers, its replacement) and others by id, so a row matches by either.
  const named = new Set<string>([id, ...held.blockedBy, ...held.blocks]);
  const under = new Set<string>([id]);
  for (const part of [...(held.parts ?? []), ...(held.partsUnderFinished ?? [])]) {
    named.add(part.id);
    under.add(part.id);
  }
  for (const other of [
    held.parentId,
    held.replacedBy,
    held.reviewOf,
    held.waitChain?.on,
    held.waitChain?.end,
    held.basis?.ref,
  ])
    if (other) named.add(other);
  // A writer's line reads its title and its change's label and link.
  for (const row of held.activityLog) {
    for (const line of [row, ...(row.folded ?? [])]) if (line.from) named.add(line.from.id);
  }
  return (
    delta.upserts.some(
      (row) =>
        named.has(row.id) ||
        named.has(row.key) ||
        (row.parentId !== null && under.has(row.parentId)),
    ) ||
    [...delta.links.added, ...delta.links.removed].some(
      (link) => link.fromId === id || link.toId === id,
    )
  );
}

/**
 * Whether the open cards, pushed whole as `cards`, may have moved the record
 * of task `id` (`tasks.detail`) since `before`, the ones pushed last: one of
 * its own - filed under the task, or listed by the held record, as a decision
 * about it that names no task is - came, changed or left. A pushed card says
 * whether the captain saw it (`Card.seen`, `Card.currentUpdateSeen`), so a
 * sighting the record lists changes it too. With no record held or no
 * earlier push heard, every push may.
 *
 * Any card on the stack changing pushes them all, about once a minute on a
 * busy computer, almost always for another task's card.
 */
export function cardsMoveRecord(
  cards: readonly Card[],
  before: readonly Card[] | undefined,
  id: string,
  held: Pick<TaskDetail, "cards"> | undefined,
): boolean {
  if (!held || !before) return true;
  const listed = new Set(held.cards.map((card) => card.id));
  const own = (all: readonly Card[]) =>
    JSON.stringify(all.filter((card) => card.taskId === id || listed.has(card.id)));
  return own(cards) !== own(before);
}

/** Whether a card's thread, pushed as a line lands on it, is of a card the held record lists. */
export function threadMovesRecord(
  thread: CardThread,
  held: Pick<TaskDetail, "cards"> | undefined,
): boolean {
  return !held || held.cards.some((card) => card.id === thread.cardId);
}

/**
 * Whether a model response of task `taskId` - a turn's end, or a call that
 * carries its own usage - may move what the record of task `id` shows: its
 * family spend counts the task and every task under it (`familySpend`). A
 * task under it answers only while it is open, so with no open work under
 * the record held, only the record's own responses and those of the parts
 * it lists, whose last response can land after they close, move it. With
 * open work under it, or no record held yet, every response may.
 */
export function responseMovesRecord(
  taskId: string,
  id: string,
  held: Pick<TaskDetail, "parts" | "partsUnderFinished"> | undefined,
): boolean {
  if (!held || taskId === id) return true;
  const parts = held.parts ?? [];
  const underFinished = held.partsUnderFinished ?? [];
  return (
    underFinished.length > 0 ||
    parts.some((part) => part.id === taskId || part.status === "open" || part.status === "active")
  );
}
