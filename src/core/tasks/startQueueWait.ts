import type { TaskView } from "@shared/tasks";
import type { TaskRecord } from "../storage/taskRecords";
import { crewFilingStateOf, queueWaitOf } from "./queueWait";
import type { TaskService } from "./taskService";

/** The wait a task's start stands on now (`queueWaitOf`), read from one record rather than a board's joined facts. */
export function startQueueWait(tasks: TaskService, record: TaskRecord): TaskView["queueWait"] {
  return queueWaitOf(
    record,
    tasks.graph.requestedStartHolds(record, "tool").queueWaits,
    tasks.graph.linksTo(record.id),
    tasks.graph.children(record.id),
    tasks.graph.awaitsFirstmateGo(record),
    tasks.graph.awaitingTag(record),
    crewFilingStateOf(record, tasks.crewFilingOrigin(record.id), () =>
      tasks.starts.stoppedByCaptain(record),
    ),
  );
}
