import type { TaskRecord } from "../storage/taskRecordTypes";
import { closedIn } from "../tasks/taskCloses";
import type { TaskService } from "../tasks/taskService";
import type { TypedWake } from "./wakes";

const keyed = (task: TaskRecord) => ({ id: task.id, key: task.key || task.id, title: task.title });

/**
 * Holds the captain chose behind other work (docs/task-graph.md, "A hold
 * behind another task"): a task stopped on the captain's word that waits on
 * other tasks. When the last of them closes, the stop ends
 * (`TaskStarts.endCaptainHold`) and the first mate hears it once, to ask the
 * captain about the task. A saved plan's stop stays, since only the captain
 * brings the plan back. It reads only typed facts - the stop line, the
 * task's waits and their closes - and starts nothing.
 */
export class HoldsBehind {
  constructor(
    private readonly options: {
      tasks: Pick<TaskService, "get" | "graph" | "starts" | "listOpen" | "listActive">;
      /** The tasks holding a plan the captain saved, which nothing reminds them of (`PutOffs.savedTasks`). */
      savedPlans: () => ReadonlySet<string>;
      notify: (wake: TypedWake) => void;
    },
  ) {}

  /**
   * Hear the task record's closes. A change listener must not write tasks
   * itself (`TaskService.onChange`), so the settle runs once the write that
   * closed the task has returned.
   */
  watch(tasks: Pick<TaskService, "onChange">): () => void {
    return tasks.onChange((change) => {
      const closed = closedIn(change);
      if (closed.length > 0) queueMicrotask(() => this.settle(closed));
    });
  }

  /**
   * End the holds behind these closed tasks, or, with none named, behind any
   * closed work: at start, for a close while the app was not running.
   */
  settle(closed?: readonly string[]): void {
    const { tasks } = this.options;
    const waiting = closed
      ? closed.flatMap((id) => tasks.graph.blocking(id))
      : [
          ...tasks.listOpen().filter((record) => record.startPolicy === "on-request"),
          ...tasks.listActive().filter((record) => record.backlogSince != null),
        ];
    if (waiting.length === 0) return;
    const seen = new Set<string>(this.options.savedPlans());
    for (const record of waiting) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      const ended = tasks.starts.endCaptainHold(record.id);
      if (!ended) continue;
      this.options.notify({
        facts: {
          kind: "captain-hold-ended",
          task: keyed(record),
          behind: ended.behind.map((task) => ({
            ...keyed(task),
            closed: task.closedReason ?? task.status,
          })),
        },
        once: `captain-hold-ended:${record.id}:${ended.stopAt}`,
      });
    }
  }
}
