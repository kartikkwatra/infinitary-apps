import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { routineRepairReviewDeferred } from "./carefulRepair";
import { refusedReviewStart } from "./carefulReview";
import { JOB_BOUND_MS } from "./idleLadder";
import { stillMoving, type Witnesses } from "./reportSort";
import { reviewCoversHead } from "./reviewCarry";

/** What the waits of a reworked merge card read of the record. */
export type ReworkWaitTasks = {
  graph: Pick<TaskService["graph"], "holdingClose" | "waitingOn" | "awaitsStart">;
  starts: Pick<TaskService["starts"], "stoppedByCaptain">;
  policiesOf: TaskService["policiesOf"];
};

export type ReviewAheadHost = {
  now(): number;
  tasks: ReworkWaitTasks;
  openReviewOf(builderId: string): TaskRecord | undefined;
  witnesses(taskId: string): Witnesses;
};

/**
 * Whether the change waits on another task before it can merge, and that
 * work can still end by itself: the same blockers a merge card is refused
 * for (`TaskGraph.blockerRefusal`). The crew works each one, or the ladder
 * asks the first mate to start it. Work only the captain can set going
 * again moves nothing, so a card waiting on it returns.
 */
export function blockerAhead(tasks: ReworkWaitTasks, record: TaskRecord): boolean {
  const blockers = tasks.graph.holdingClose(record.id, record);
  const path = new Set([record.id]);
  return blockers.length > 0 && !blockers.some((blocker) => standsStill(tasks, blocker, path));
}

/**
 * The captain stopped this work or it is parked in the backlog, or work it
 * waits on is. A dropped wait under it is on the captain's stack already, as
 * the card that asks what becomes of the work behind it.
 */
function standsStill(tasks: ReworkWaitTasks, task: TaskRecord, path: ReadonlySet<string>): boolean {
  if (task.status !== "open") return task.status === "active" && task.backlogSince != null;
  if (tasks.starts.stoppedByCaptain(task)) return true;
  const onPath = new Set([...path, task.id]);
  return tasks.graph
    .waitingOn(task.id)
    .some((blocker) => !onPath.has(blocker.id) && standsStill(tasks, blocker, onPath));
}

/**
 * Whether an independent review of the change at `head` is still ahead: open
 * with no verdict there, or, on Careful work, owed with none open. A review
 * under way holds for as long as it moves. One that only the first mate can
 * set going holds to the background-job bound from `since`, when the
 * crewmate last stopped, so a review nobody starts or ends keeps no card
 * away for good.
 */
export function reviewAhead(
  record: TaskRecord,
  head: string,
  since: number,
  host: ReviewAheadHost,
): boolean {
  const { tasks } = host;
  const open = host.openReviewOf(record.id);
  const review = open && refusedReviewStart(open) === undefined ? open : undefined;
  if (review) {
    if (standsStill(tasks, review, new Set([record.id]))) return false;
    if (reviewMoves(review, host)) return true;
  }
  const { delivery } = record;
  const read = delivery?.reviewSha === head && delivery.reviewVerdict !== undefined;
  if (read || reviewCoversHead(delivery, head)) return false;
  const owed =
    review !== undefined ||
    (tasks.policiesOf(record)?.rigor.value === "reviewed" &&
      !routineRepairReviewDeferred(record, head));
  return owed && host.now() - since < JOB_BOUND_MS;
}

/** Its next turn runs, or starts with nobody asked, or it asks the captain on a card of its own. */
function reviewMoves(review: TaskRecord, host: ReviewAheadHost): boolean {
  if (review.status === "open") return !host.tasks.graph.awaitsStart(review);
  if (review.activity === "running" || review.activity === "starting") return true;
  const witnesses = host.witnesses(review.id);
  return stillMoving(witnesses) || witnesses.decisionCardOpen;
}
