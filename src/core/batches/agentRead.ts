import { randomBytes } from "node:crypto";
import type { BatchHoldRow } from "@shared/batches";
import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import { fenced } from "@shared/outsideData";
import { readerFenceLabel } from "../orchestrator/githubGateway";
import { servedTaskTitle } from "../orchestrator/readerData";
import { type BatchLine, batchLines } from "../prompts/batchLines";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { Batches } from "./batches";
import { batchesViewOf } from "./viewSources";

/** What narrows the read: a project's or a task's key or id. */
export type BatchesAsk = { project?: string; key?: string };

/**
 * What the Batches panel shows, as `tasks` with `batches` answers an agent: the panel's own two
 * reads, `batches.list` (`batchesViewOf`) and the board, so the two cannot disagree. It waits
 * for the board as the panel does (`TaskProtocol.boardRead`), since without it no hold or
 * left-out change could say who has its next step.
 */
export async function readBatches(
  services: {
    repos: RepoRegistry;
    batches: Pick<Batches, "checksReading" | "practiceSnapshot">;
    tasks: TaskService;
    board: () => Promise<readonly BatchHoldRow[]>;
  },
  ask: BatchesAsk,
): Promise<BatchLine[]> {
  const { repos, tasks } = services;
  const only = (text: string): BatchLine[] => [{ project: "", part: "", text }];
  const wanted = ask.project?.trim();
  const project = wanted ? (tasks.projects.byKey(wanted) ?? tasks.projects.get(wanted)) : undefined;
  // i18n-exempt: served to the first mate and crew in English
  if (wanted && !project) return only(`No project matches ${wanted}.`);
  const key = ask.key?.trim();
  const task = key ? tasks.resolve(key) : undefined;
  // i18n-exempt: served to the first mate and crew in English
  if (key && !task) return only(`No task matches ${key}.`);
  const rows = await services.board();
  // A failed start's reason is kept to be said in the reader's language, and an agent reads English.
  const view = inLanguage(SOURCE_LANGUAGE, () => batchesViewOf(services));
  const shown = project
    ? { repos: view.repos.filter((repo) => repo.projectId === project.id) }
    : view;
  if (shown.repos.length === 0)
    return only(
      project
        ? // i18n-exempt: served to the first mate and crew in English
          `${project.key} does not merge in batches.`
        : // i18n-exempt: served to the first mate and crew in English
          "No project merges in batches.",
    );
  const lines = batchLines(
    shown,
    rows,
    {
      title: (entry) =>
        servedTaskTitle({ id: entry.taskId, title: entry.title }, tasks.graph, "line"),
      host: (repoId, words) =>
        fenced(words, {
          label: readerFenceLabel(repos.get(repoId)?.host?.kind ?? "none"),
          value: randomBytes(8).toString("hex"),
          at: Date.now(),
        }),
      project: (repo) => {
        const owner = repo.projectId ? tasks.projects.get(repo.projectId) : undefined;
        const lives = repo.place ? ` on ${repo.place}` : "";
        return owner ? `${owner.key}, ${repo.name}${lives}` : `${repo.name}${lives}`;
      },
    },
    task && { id: task.id, key: task.key },
  );
  if (task && lines.length === 0) {
    const own = tasks.projects.get(task.projectId ?? "");
    const batched = view.repos.some((repo) => repo.projectId === task.projectId);
    return only(
      own && !batched
        ? // i18n-exempt: served to the first mate and crew in English
          `${task.key} is in no batch: ${own.key} does not merge in batches.`
        : // i18n-exempt: served to the first mate and crew in English
          `${task.key} is not in line, in an open batch, left out of one or in one that ended in the last day${project ? `, in ${project.key}` : ""}.`,
    );
  }
  return lines;
}
