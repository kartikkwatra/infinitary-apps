import type { TaskRecord } from "../storage/taskRecordTypes";
import type { TaskService } from "./taskService";

type MovingTasks = Pick<TaskService, "movingOffComputer" | "keptUntilWrite"> & {
  graph: { openChildren(taskId: string): TaskRecord[] };
};

/** Whether the task's own independent review is still open. */
export function reviewOpen(tasks: Pick<MovingTasks, "graph">, taskId: string): boolean {
  return tasks.graph.openChildren(taskId).some((child) => child.shape?.kind === "review");
}

/**
 * The tasks whose move off this computer takes their heavy runs out of its
 * line (docs/heavy-runs.md, "A task that moves"). A move that waits for the
 * task's own independent review leaves them in: the review may need the
 * crewmate's next runs, so refusing them would leave the move and the
 * review each waiting on the other.
 *
 * Kept until a task write: when a line's places move, every held claim asks
 * again in one turn, three times each, and reading 20 waiting moves' reviews
 * for each ask held the main thread for 44 ms with 111 claims held (INF-17248).
 */
export function movingOffLine(tasks: MovingTasks, computerId: string): readonly string[] {
  return tasks.keptUntilWrite(`moving-off-line:${computerId}`, () =>
    tasks.movingOffComputer(computerId).filter((taskId) => !reviewOpen(tasks, taskId)),
  );
}
