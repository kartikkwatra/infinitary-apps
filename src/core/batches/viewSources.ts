import type { BatchesView } from "@shared/batches";
import { isRepairAssessment } from "@shared/checkRepair";
import { forgeOf, forgePlace } from "@shared/forge";
import { candidateHead, standingAuthorization } from "../orchestrator/mergeAuthorization";
import { TaskService } from "../tasks/taskService";
import { reviewBuilderOf } from "../tasks/taskView";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { Batches } from "./batches";
import { type BatchesViewSources, batchesView } from "./view";

/** What `batches.list` answers now (docs/forge.md, "The Batches panel"). */
export function batchesViewOf(services: {
  repos: RepoRegistry;
  batches: Pick<Batches, "checksReading" | "practiceSnapshot">;
  tasks: TaskService;
}): BatchesView {
  return batchesView({
    repos: services.repos.list(),
    projectOf: (repoId) => services.repos.projectOf(repoId)?.id,
    place: (repo) => forgePlace(forgeOf(repo.origin)) ?? undefined,
    reading: (repoId) => services.batches.checksReading(repoId),
    practice: (repoId) => services.batches.practiceSnapshot(repoId),
    ...batchTaskSources(services.tasks),
    now: Date.now(),
  });
}

/** What `batches.list` reads of each task from the task record (docs/forge.md, "The Batches panel"). */
export function batchTaskSources(
  tasks: TaskService,
): Pick<BatchesViewSources, "task" | "approval" | "review"> {
  return {
    task: (taskId) => {
      const task = tasks.get(taskId);
      return task ? { key: task.key, title: task.title } : undefined;
    },
    approval: (taskId) => {
      const kept = standingAuthorization(tasks.get(taskId)?.delivery);
      return kept ? { head: candidateHead(kept), waits: kept.waiting?.on ?? null } : undefined;
    },
    review: (taskId) =>
      tasks.graph
        .children(taskId)
        .find(
          (child) =>
            !TaskService.isClosed(child) &&
            (reviewBuilderOf(child) === taskId || isRepairAssessment(child.shape)),
        )?.id,
  };
}
