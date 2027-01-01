import type { RepoView } from "@shared/repos";
import { CLOUD, type RunsIn, savedRunsIn } from "@shared/runsIn";
import type { TaskRecord } from "../storage/taskRecordTypes";
import type { RunsOnPlaceId } from "./taskRunsOn";

type Repo = Partial<Pick<RepoView, "kind" | "runsIn">>;
type Task = Pick<TaskRecord, "startedAt" | "runsIn" | "shape">;

/**
 * Where a task's commands run (docs/worker-environments.md, "In the app"):
 * as settled at its start, else in a cloud sandbox where its Runs on
 * (`placeOf`) says so, else as its project's Runs in says now. Work done in a
 * folder itself, such as a folder repair or the personal workspace, and a
 * reader, which runs no command, never have a container.
 */
export function runsInOf(record: Task, repo: Repo | undefined, place: RunsOnPlaceId): RunsIn {
  return savedRunsIn(runsInAsSaved(record, repo, place));
}

/** The same as a row keeps it, so a claim can save a name this build does not know and that task alone then fails. */
export function runsInAsSaved(
  record: Task,
  repo: Repo | undefined,
  place: RunsOnPlaceId,
): string | null {
  if (record.startedAt) return record.runsIn ?? null;
  if (!repo || repo.kind === "personal") return null;
  if (record.shape?.in_place || record.shape?.unsafe_data_reader) return null;
  return place === CLOUD ? CLOUD : (repo.runsIn ?? null);
}
