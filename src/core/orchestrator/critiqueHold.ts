import type { Card } from "@shared/cards";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { JOB_BOUND_MS } from "./jobBound";

/**
 * Whether a plan card the captain's Critique press sent away still waits
 * for its critique (docs/delivery-rigor.md, "Critiquing a plan"): while the
 * critique runs, and once its verdict is in until the planner's close-out
 * after it, which is the turn that answers the findings. A critique that
 * did not run, a planner that closed, a card the record no longer names and
 * the background-job bound from the press each end it, so nothing keeps a
 * plan away for good. Read from the record alone, so after a restart a
 * running critique still holds the card; the restart ends every turn, so
 * it is the close-out a finished one waits for.
 */
export function critiqueHolds(
  record: TaskRecord | undefined,
  card: Pick<Card, "id" | "taskId">,
  closeOut: boolean,
  now: number,
): boolean {
  if (!record || TaskService.isClosed(record) || card.taskId !== record.id) return false;
  const critique = record.delivery?.planCritique;
  const run = critique?.run;
  if (!run || run.awayAt === undefined || run.cardId !== card.id) return false;
  if (critique?.shown?.cardId !== card.id) return false;
  if (now - run.awayAt >= JOB_BOUND_MS) return false;
  if (run.state === "running") return true;
  return run.state === "done" && !closeOut;
}
