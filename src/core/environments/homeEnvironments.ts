import { join } from "node:path";
import type { HostCapabilities } from "../host";
import type { AppPaths } from "../paths";
import type { StandIns } from "../standIns";
import type { TaskService } from "../tasks/taskService";
import { type CloudSandboxes, cloudSandboxes, cloudTask } from "./cloudSandboxes";
import { computerEnvironments } from "./computerEnvironments";
import type { TaskEnvironments } from "./taskEnvironments";

type Cloud = Parameters<typeof cloudSandboxes>[0];
type Here = Parameters<typeof computerEnvironments>[0];

/**
 * The first mate's computer's own environments: the containers and cloud
 * machines of the tasks here whose project runs in one, and the cloud
 * accounts those machines are rented from (docs/worker-environments.md).
 * Integrations are built from the accounts, so they are reached only later.
 */
export function homeEnvironments({
  host,
  paths,
  standIns,
  db,
  tasks,
  secrets,
  integrations,
  load,
  sample,
}: {
  host: Pick<HostCapabilities, "app">;
  paths: AppPaths;
  standIns: StandIns;
  db: Cloud["db"];
  tasks: Pick<TaskService, "get">;
  secrets: Cloud["secrets"];
  integrations: () => { useOn: { standing: Cloud["standing"] }; changed: Cloud["changed"] };
  load: Here["load"];
  sample: Here["sample"];
}): { cloud: CloudSandboxes; environments: TaskEnvironments } {
  const dataDir = paths.userData;
  const resourcesDir = host.app.packaged ? host.app.resourcesDir : host.app.appDir;
  const log = (line: string) => console.warn(`[environments] ${line}`);
  const cloud = cloudSandboxes({
    db,
    secrets,
    dataDir,
    resourcesDir,
    taskOf: (taskId) => cloudTask(tasks.get(taskId)),
    standing: (id, projectId) => integrations().useOn.standing(id, projectId),
    environments: () => environments,
    changed: () => integrations().changed(),
    address: standIns.cloudAddress,
    log,
  });
  const environments = computerEnvironments({
    dataDir,
    resourcesDir,
    folderOf: (taskId) => join(paths.crewmatesDir, taskId),
    runsInside: (taskId) => Boolean(tasks.get(taskId)?.runsIn),
    load,
    sample,
    copyInside: standIns.copyInside,
    cloud: cloud.clouds,
    log,
  });
  return { cloud, environments };
}
