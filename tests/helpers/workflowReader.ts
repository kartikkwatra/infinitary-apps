import type { Forge } from "../../src/core/forge";
import { WorkflowEvidenceService } from "../../src/core/orchestrator/workflowEvidence";
import type { TaskService } from "../../src/core/tasks/taskService";
import type { RepoRegistry } from "../../src/core/workspace/repoRegistry";

/** A closed task, so its reads arm no watch. */
const closed = {
  get: (id: string) => ({ id, repoId: "r", worktreeDir: "/unused", status: "merged" }),
} as unknown as TaskService;

/** The crew's workflow service over `forge`, for a closed task unless given real ones. */
export const workflowService = (forge: () => Forge, tasks: TaskService = closed) =>
  new WorkflowEvidenceService({
    tasks,
    repos: {
      get: () => ({ path: "/unused", origin: "https://github.com/acme/meter.git" }),
    } as unknown as RepoRegistry,
    forgeFor: forge,
  });

export function workflowReader(forge: () => Forge) {
  const service = workflowService(forge);
  return (input: Parameters<WorkflowEvidenceService["read"]>[1]) => service.read("t", input);
}
