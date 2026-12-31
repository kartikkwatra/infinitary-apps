import { join } from "node:path";
import type { Questions } from "../../../worker-environments/drivers/container/runtimes.ts";
import type { LoadLine } from "../placed/loadLine";
import { configureInsideCopies } from "../workspace/insideCopy";
import { pathExists } from "../workspace/worktreeLink";
import { containerOwner, ENVIRONMENTS_DIR } from "./environmentFolders";
import { TaskEnvironments, type TaskEnvironmentsOptions } from "./taskEnvironments";

/**
 * Destroys every container the app profile at `dataDir` made here, once
 * nothing of it runs: no task of its own closes them any more. Answers
 * whether none can be left; a runtime that did not answer, or failed at one,
 * may still hold some. Its questions are among `questions`, or end before it
 * answers.
 */
export async function endEveryContainer(options: {
  dataDir: string;
  log: (line: string) => void;
  questions?: Questions;
  hostOf?: TaskEnvironmentsOptions["hostOf"];
}): Promise<boolean> {
  const { dataDir, log, questions } = options;
  if (!(await pathExists(join(dataDir, ENVIRONMENTS_DIR)))) return true;
  if (questions?.ended) return false;
  const environments = profileEnvironments({
    ...options,
    // Nothing is run in a container here, so none of the scripts this names is read.
    resourcesDir: dataDir,
    folderOf: (taskId) => join(dataDir, "tasks", taskId),
    runsInside: () => true,
  });
  const unanswered = await environments
    .sweep(() => false)
    .catch((error: unknown) => {
      // i18n-exempt: a log line
      log(`its containers were not all removed: ${String(error)}`);
      return undefined;
    })
    .finally(() => (questions ? undefined : environments.dispose()));
  // i18n-exempt: a log line
  if (unanswered?.length) log(`its containers stay, as ${unanswered.join(", ")} did not answer`);
  return unanswered?.length === 0;
}

/**
 * This computer's task containers, on the home and on every computer that
 * runs work alike. `dataDir` is the app profile's own, whose hash marks each
 * container it makes, so two profiles on one computer keep apart. The work of
 * a task whose copy is inside one is then found there wherever it is read.
 */
export function computerEnvironments(options: ProfileEnvironments): TaskEnvironments {
  const environments = profileEnvironments(options);
  configureInsideCopies((taskId) => environments.copyInside(taskId));
  return environments;
}

type ProfileEnvironments = {
  dataDir: string;
  /** The folder the app's `worker-environments` scripts ship in (electron-builder.yml). */
  resourcesDir: string;
  folderOf: TaskEnvironmentsOptions["folderOf"];
  runsInside: TaskEnvironmentsOptions["runsInside"];
  load?: LoadLine;
  /** Takes a resource reading here, which the line then hears (`ResourceSampler.readAgain`). */
  sample?: () => Promise<unknown>;
  log: (line: string) => void;
  copyInside?: boolean | undefined;
  questions?: Questions;
  hostOf?: TaskEnvironmentsOptions["hostOf"];
  /** On the first mate's computer alone (`cloudSandboxes`). */
  cloud?: TaskEnvironmentsOptions["cloud"];
};

function profileEnvironments(options: ProfileEnvironments): TaskEnvironments {
  const { dataDir, resourcesDir, folderOf, runsInside, load, sample, log } = options;
  const { copyInside, questions, hostOf, cloud } = options;
  return new TaskEnvironments({
    stateDir: join(dataDir, ENVIRONMENTS_DIR),
    scriptsDir: join(resourcesDir, "worker-environments"),
    owner: containerOwner(dataDir),
    folderOf,
    runsInside,
    ...(load ? { load: (taskId: string) => load.forTask(taskId) } : {}),
    // A reading someone else asked for serves the line too, so none is taken beside it.
    ...(load && sample
      ? {
          reading: () => {
            // i18n-exempt: a log line
            if (load.unread)
              sample().catch((error: unknown) => log(`no resource reading: ${String(error)}`));
          },
        }
      : {}),
    log,
    ...(copyInside ? { copyInside } : {}),
    ...(questions ? { questions } : {}),
    ...(hostOf ? { hostOf } : {}),
    ...(cloud ? { cloud } : {}),
  });
}
