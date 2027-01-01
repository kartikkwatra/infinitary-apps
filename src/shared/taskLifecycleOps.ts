import { z } from "zod";

/** The task operations a panel may name, apart from the card effects' schemas (cardEffects.ts), which reach the host's own operations. */

/**
 * The host ops the task record's footer and the task board run, on one
 * task. `drop-task` is the footer's own, and `queue-task` and
 * `unqueue-task` the board's (src/shared/taskQueue.ts): none is a card host
 * effect. `start-anyway` is the captain's Start now on a task that waits for
 * a computer with room, a move of its own so that no first Start, card
 * button or older app passes that wait (docs/task-board.md, "Start now on a
 * task that waits for room").
 */
export const TASK_LIFECYCLE_OPS = [
  "answer-done",
  "dismiss-question",
  "start-task",
  "start-again",
  "start-anyway",
  "stop-task",
  "continue-task",
  "drop-task",
  "queue-task",
  "unqueue-task",
  "show-card",
] as const;

export const taskLifecycleOpSchema = z.enum(TASK_LIFECYCLE_OPS);
export type TaskLifecycleOp = z.infer<typeof taskLifecycleOpSchema>;

/**
 * The graph effects the captain reviewed before Drop task. The host
 * recomputes the same lists and writes only when they still match.
 * `parts` is empty when the drop may proceed: open parts are refused.
 */
export const dropTaskReviewSchema = z.object({
  parts: z.array(z.string().min(1).max(64)).max(64),
  waiting: z.array(z.string().min(1).max(64)).max(64),
  underway: z.array(z.string().min(1).max(64)).max(64),
});
export type DropTaskReview = z.infer<typeof dropTaskReviewSchema>;
