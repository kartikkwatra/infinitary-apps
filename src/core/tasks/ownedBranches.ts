import type { TaskService } from "./taskService";

/**
 * The branches a task owns anywhere on its project's host: its recorded
 * branch and each branch it named through the app by opening a change from
 * it (docs/forge.md, "Crew git through the app"). The push rule moves only
 * these and the branches the task created through the git endpoint, and a
 * run read on one of them is the task's own run (docs/forge.md, "The run watch").
 */
export function ownedBranches(
  tasks: Pick<TaskService, "get" | "changesFor">,
  taskId: string,
): string[] {
  const task = tasks.get(taskId);
  const declared = tasks
    .changesFor(taskId)
    .filter((change) => change.raisedBy.task === taskId)
    .map((change) => change.head.branch);
  return [...(task?.branch ? [task.branch] : []), ...declared];
}

/** The numbers of the change requests the task opened on its project's host. */
export function ownedChangeNumbers(
  tasks: Pick<TaskService, "changesFor">,
  taskId: string,
): number[] {
  return tasks
    .changesFor(taskId)
    .flatMap((change) =>
      change.raisedBy.task === taskId && change.handle ? [change.handle.number] : [],
    );
}
