import { type RepoView, RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { readsBuilder } from "./readsBuilder";
import type { TaskWriter } from "./taskWriter";

/** What a task's place is read from: its record, or one about to exist. */
export type PlacedTask = {
  repoId?: string | null;
  parentId?: string | null;
  branch?: string;
  sessionFile?: string | null;
  placement?: TaskRecord["placement"];
  deviceId?: string | null;
  startedAt?: TaskRecord["startedAt"];
  runsIn?: TaskRecord["runsIn"];
  shape?: {
    kind?: string;
    kind_source?: string;
    runs_on_ask?: string;
    in_place?: object;
    unsafe_data_reader?: boolean;
  } | null;
};

export type RunsOnRepo = Partial<Pick<RepoView, "kind" | "runsOn">>;

export type RunsOnReads = {
  task(id: string): PlacedTask | undefined;
  repo(id: string): RunsOnRepo | undefined;
};

/**
 * One of the places Runs on names (docs/helper.md, "Runs on"): null is the
 * first mate's own computer, `AUTOMATIC_COMPUTER` lets the app compare the
 * computers, `CLOUD` is a cloud sandbox, and anything else is a computer's id.
 */
export type RunsOnPlaceId = string | null;

export type RunsOnAnswer = { place: RunsOnPlaceId; from: "task" | "parent" | "project" };

/** A record's parents are walked no further, so a damaged chain ends. */
const MOST_PARENTS = 64;

/** What a task keeps of its files at the place it began in, a start put back in line included. */
const begun = (task: PlacedTask) => Boolean(task.startedAt || task.branch || task.sessionFile);

/** The place a task that began, or that Automatic chose a computer for, keeps until it is moved. */
function keptPlace(task: PlacedTask): { place: string | null } | undefined {
  if (task.placement) return { place: task.placement.snapshot.computerId };
  if (begun(task)) return { place: task.runsIn === CLOUD ? CLOUD : (task.deviceId ?? null) };
  return undefined;
}

/**
 * Work in a folder itself, the personal workspace, a task with no project and
 * a reader of unsafe outside text never go to a cloud sandbox, whatever they
 * would follow.
 */
export function mayUseCloud(task: PlacedTask, repo: RunsOnRepo | undefined): boolean {
  return Boolean(
    repo && repo.kind !== "personal" && !task.shape?.in_place && !task.shape?.unsafe_data_reader,
  );
}

/**
 * What Runs on says for a task, in its one order: a review follows its
 * builder, then the task's own, its nearest parent's that has one, and its
 * project's. It says nothing of whether that place can take the task.
 */
export function runsOnOf(task: PlacedTask, reads: RunsOnReads): RunsOnAnswer {
  const answer = named(task, reads);
  const repo = task.repoId ? reads.repo(task.repoId) : undefined;
  return answer.place === CLOUD && !mayUseCloud(task, repo) ? { ...answer, place: null } : answer;
}

function named(task: PlacedTask, reads: RunsOnReads): RunsOnAnswer {
  const parentOf = (at: PlacedTask) => (at.parentId ? reads.task(at.parentId) : undefined);
  let builder: PlacedTask | undefined;
  for (let at = task, n = 0; readsBuilder(at) && n < MOST_PARENTS; n++) {
    const next = parentOf(at);
    if (!next) break;
    builder = at = next;
  }
  if (builder) {
    // A review has a word of its own only where a person took it off the cloud its builder is in.
    const off = task.shape?.runs_on_ask;
    const kept = keptPlace(builder);
    // One whose builder waits to start goes where that would.
    const { place } = kept ?? runsOnOf(builder, reads);
    if (place === CLOUD && off && off !== CLOUD)
      return { place: off === RUNS_ON_THIS_MAC ? null : off, from: "task" };
    if (kept || place === CLOUD) return { place, from: "parent" };
    return { place: builder.deviceId ?? null, from: "parent" };
  }
  for (let at: PlacedTask | undefined = task, n = 0; at && n < MOST_PARENTS; n++) {
    const ask = at.shape?.runs_on_ask;
    if (ask)
      return { place: ask === RUNS_ON_THIS_MAC ? null : ask, from: n === 0 ? "task" : "parent" };
    at = parentOf(at);
  }
  const repo = task.repoId ? reads.repo(task.repoId) : undefined;
  return { place: repo?.runsOn ?? null, from: "project" };
}

/** Where a task runs: the place it keeps, else what its Runs on says now. */
export function placeOf(task: PlacedTask, reads: RunsOnReads): RunsOnPlaceId {
  return (keptPlace(task) ?? runsOnOf(task, reads)).place;
}

/** Whether its commands run in a cloud sandbox, or would when it starts. */
export const inCloud = (task: PlacedTask, reads: RunsOnReads): boolean =>
  placeOf(task, reads) === CLOUD;

export const readsOf = (writer: Pick<TaskWriter, "store" | "repoOf">): RunsOnReads => ({
  task: (id) => writer.store.get(id),
  repo: (repoId) => writer.repoOf({ repoId }),
});
