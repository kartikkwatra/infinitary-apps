import { type TaskStatusInput, taskStatusOf } from "./taskPresentation.ts";
import type { TaskView } from "./tasks.ts";

/**
 * The task record's action bar (FI3-565 direction A, piece 4; the design
 * skill's TaskRecord): every open record ends in one row of buttons - the end
 * slot at its left edge, the next slot at its right (FI3-948) - read only
 * from the task's typed fields, never from its prose. It says nothing of its
 * own at rest - the status reason and the body's attention box say what
 * happens next - except why a start could not begin, beside Try again. Dropped work may start again; Done records have none.
 *
 * - `end`: the one way to end the task from its record, labelled Drop task
 *   in every state (the captain's `end_verb`). Before the work starts it is
 *   the footer's own `drop-task` (the record stays, nothing to keep); once
 *   started it is the stall card's `stop-task`, which ends the task and
 *   keeps a copy of its unfinished work. Null where no host op ends the
 *   row: the Firstmate's own decision and operation rows, and open work an
 *   earlier version returned to the queue still marked started (a start
 *   that began no crewmate now leaves it never started, `returnStart`).
 * - `next`: `start` on open work that waits for the captain's word - on
 *   request, held or not - and on started work back in the backlog
 *   (INF-2062), with no parts; `reopen-plan` in its place on a plan the
 *   captain saved, which that same start brings back and builds nothing (`blocked`, and disabled, while
 *   something it waits on is still open; blocked work offers it whatever its
 *   policy), `continue` on Interrupted work, except a turn held after the app stopped
 *   under it twice, `show-card` while a decision
 *   card waits (`end_while_waiting`: the end slot stays), else null -
 *   nothing needs the captain. Work that starts by itself, queued or held
 *   for a later start, gets no Start, except work that waits for a computer
 *   with room: `start-anyway`, which asks once in `startAnywayAsk`'s words.
 *   The next slot follows the shared status's precedence, so a waiting decision
 *   outranks an interruption or a blocker.
 */
export type RecordBarEnd = "drop-task" | "stop-task" | "dismiss-question";
export type RecordBarNext =
  | "start"
  | "reopen-plan"
  | "try-again"
  | "starting"
  | "start-again"
  | "start-anyway"
  | "continue"
  | "show-card"
  | "answer-done";
export type RecordBar = {
  end: RecordBarEnd | null;
  next: RecordBarNext | null;
  /** The next slot's Start is shown disabled: something it waits on is still open. */
  blocked: boolean;
};
export type RecordBarInput = TaskStatusInput &
  Pick<
    TaskView,
    | "kind"
    | "startedAt"
    | "children"
    | "blockedBy"
    | "replacedBy"
    | "startAttempt"
    | "startNotice"
    | "awayCardId"
    | "savedPlan"
  >;

export function recordBarOf(task: RecordBarInput): RecordBar | null {
  if (task.status === "done") return null;
  if (task.status === "dropped") {
    return task.kind === "work" && !task.replacedBy && task.children.total === 0
      ? { end: null, next: "start-again", blocked: false }
      : null;
  }
  if (task.answerNoteId) return { end: "stop-task", next: "answer-done", blocked: false };
  const work = task.kind === "work";
  const end: RecordBarEnd | null = !work
    ? task.kind === "decision" && task.waitingCardId
      ? "dismiss-question"
      : null
    : isUnstartedWork(task)
      ? "drop-task"
      : task.status === "active"
        ? "stop-task"
        : null;
  // The bar acts on this task, never on its parts: a parent's word may follow
  // a part's card or interruption (INF-6805 piece 2), which that part's own
  // record answers, so the bar reads the parent's own status.
  const { mark } = taskStatusOf(task.partsStatus ? { ...task, partsStatus: undefined } : task);
  const parent = task.status === "open" && task.children.total > 0;
  // Start picks started work up from the backlog whatever it waits on: its crewmate goes on waiting.
  const backlog = task.status === "active" && task.backlogSince !== undefined;
  const blocked = !backlog && (task.blockedBy.length > 0 || task.flags.blocked);
  // A task handed to the first mate has had its start (`TaskView.firstmate`).
  const startable =
    backlog ||
    (task.status === "open" &&
      !parent &&
      task.firstmate !== "handed" &&
      (task.startPolicy === "on-request" || blocked));
  const next: RecordBarNext | null =
    mark === "waiting"
      ? task.waitingCardId || (task.requiredAction && task.requiredAction.state !== "blocked")
        ? "show-card"
        : null
      : // A card away for its critique or advice comes forward early from its record
        // (docs/delivery-rigor.md, "Critiquing a plan").
        task.awayCardId
        ? "show-card"
        : mark === "starting"
          ? "starting"
          : !work
            ? null
            : startable
              ? task.startNotice
                ? "try-again"
                : task.savedPlan
                  ? "reopen-plan"
                  : "start"
              : task.status === "open" &&
                  task.startPolicy === "when-ready" &&
                  !parent &&
                  task.firstmate !== "handed" &&
                  task.queueWait?.startNow
                ? "start-anyway"
                : // A held turn crashed the app twice: Continue would replay it, and the
                  // first mate chooses the way on (docs/inbox.md, "A turn the app stops under twice").
                  mark === "interrupted" && !task.workPosture?.crashHeld
                  ? "continue"
                  : null;
  return {
    end: mark === "starting" ? null : end,
    next,
    blocked: next === "starting" || ((next === "start" || next === "try-again") && blocked),
  };
}

/**
 * Open work that has never started. The record's Drop task is offered only
 * here, and the host refuses a drop that no longer matches.
 */
export function isUnstartedWork(
  task: Pick<TaskView, "kind" | "status" | "startedAt" | "activity">,
): boolean {
  return (
    task.kind === "work" &&
    task.status === "open" &&
    task.startedAt == null &&
    task.activity == null
  );
}
