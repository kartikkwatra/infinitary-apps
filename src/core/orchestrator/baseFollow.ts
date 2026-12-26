import type { BatchRecord } from "@shared/batches";
import { endedBuiltOnVersions } from "../batches/branchVersions";
import { LEFT_OUT_WORDS } from "../batches/combine";
import { builtOnVersions, versionsCarrying } from "../batches/line";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskGraph } from "../tasks/taskGraph";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";

/**
 * The part a task was built on (`shape.built_on`) and that part's newest
 * approved version, while the part is live, unmerged and approved to merge
 * (docs/task-graph.md, "Following the part under it"). `from` is the version
 * the task's recorded base names now. Undefined for a task built on no part,
 * or once that part merged, closed or lost its approval: those are the
 * batch line's and the idle ladder's other rules.
 */
export function newestBase(
  tasks: TaskService,
  record: Pick<TaskRecord, "shape"> | undefined,
): { task: TaskRecord; branch: string; from: string; newest: string } | undefined {
  const builtOn = tasks.graph.unmergedBuiltOn(record);
  if (!builtOn || TaskService.isClosed(builtOn.task)) return undefined;
  const approval = builtOn.task.delivery?.mergeAuthorization;
  if (!approval || !TaskGraph.approvedToMerge(builtOn.task)) return undefined;
  return {
    task: builtOn.task,
    branch: approval.target.branch,
    from: builtOn.head,
    newest: TaskGraph.newestApproved(approval),
  };
}

/**
 * Follow the part under a task at a version of the task the host observes
 * (docs/task-graph.md, "Following the part under it"): when `head` holds the
 * newest approved version of the part the task was built on, the task's
 * recorded base moves to that version through its one writer; when it does
 * not, the batch line's own words say why that version cannot merge, which
 * a merge card refuses with. Undefined when nothing stands in the way,
 * including a `head` this checkout does not hold, which the batch line
 * still checks when it combines.
 */
export async function followBase(
  tasks: TaskService,
  taskId: string,
  head: string,
  /** Each project's batch record: a version rebuilt on a batch that carries the part counts as built on it. */
  repos?: { get(repoId: string): { batch?: BatchRecord } | undefined },
): Promise<string | undefined> {
  const record = tasks.get(taskId);
  const base = newestBase(tasks, record);
  const builtOn = record?.shape?.built_on;
  if (!record?.repoDir || !base || !builtOn) return undefined;
  const held = await holds(record.repoDir, head, base.newest);
  if (held === null) return undefined;
  if (!held) {
    const batch = record.repoId ? repos?.get(record.repoId)?.batch : undefined;
    const carriers = batch
      ? versionsCarrying(batch, taskId, { taskId: base.task.id, head: base.newest })
      : [];
    for (const version of carriers)
      if (await holds(record.repoDir, head, version)) return undefined;
    return LEFT_OUT_WORDS.behindBase(base.newest);
  }
  if (base.newest !== base.from)
    tasks.placement.setBuiltOn(taskId, { ...builtOn, head: base.newest });
  return undefined;
}

/**
 * Whether `head` builds on `ancestor`; null when `head` is not a commit in
 * this checkout. A commit the checkout holds comes with every commit it
 * builds on, so an `ancestor` missing here is one `head` does not build on.
 */
async function holds(repoDir: string, head: string, ancestor: string): Promise<boolean | null> {
  const here = await git(repoDir, ["cat-file", "-e", `${head}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!here) return null;
  return git(repoDir, ["merge-base", "--is-ancestor", ancestor, head]).then(
    () => true,
    () => false,
  );
}

/**
 * Every version a change of `record` may sit on now, as the record names
 * them (docs/delivery-rigor.md, "Repairs"): the version of the part it was
 * built on that it started on and that part's pushed versions, merged or
 * not, and each batch or practice version its change was rebuilt on
 * (`builtOnVersions`). A repair's new base is checked against these.
 */
export function changeBaseCandidates(
  tasks: TaskService,
  record: TaskRecord,
  repos?: { get(repoId: string): { batch?: BatchRecord } | undefined },
): string[] {
  const part = tasks.graph.startedOn(record);
  const pushed = part
    ? (tasks.changeFor(part.task.id)?.versions ?? []).map((version) => version.head).reverse()
    : [];
  const batch = record.repoId ? repos?.get(record.repoId)?.batch : undefined;
  return [
    ...new Set([
      ...(part ? [part.head, ...pushed] : []),
      ...(batch ? builtOnVersions(batch, record.id) : []),
    ]),
  ];
}

/**
 * Every version an approved change of `record` may have been built on: those
 * it may sit on now (`changeBaseCandidates`) and each version of a batch
 * that has ended since (`endedBuiltOnVersions`). Which one an approved head
 * holds is git's to say (`approvedChangeBase`).
 */
export function approvedBaseCandidates(
  tasks: TaskService,
  record: TaskRecord,
  repos?: { get(repoId: string): { batch?: BatchRecord } | undefined },
): string[] {
  const batch = record.repoId ? repos?.get(record.repoId)?.batch : undefined;
  return [
    ...new Set([
      ...changeBaseCandidates(tasks, record, repos),
      ...(batch ? endedBuiltOnVersions(batch, record.id) : []),
    ]),
  ];
}

/**
 * The versions of other tasks an approved head holds that `newBase` does
 * not, whether or not the change's own record names one: a crewmate may move
 * its branch onto another task's version by itself (INF-17102). Only a
 * version of work that goes in by itself counts (`goesInByItself`), since
 * any other work under the approved head goes in with it, and never one that
 * carries an earlier version of this change, whose files it would hide. None
 * when git cannot read the range: the approved change is then read from the
 * recorded candidates alone, which asks for more paths, never fewer.
 */
export async function stackedOnVersions(
  tasks: TaskService,
  record: TaskRecord,
  repoDir: string,
  approvedHead: string,
  newBase: string,
): Promise<string[]> {
  if (!record.repoId) return [];
  const listed = await git(repoDir, ["rev-list", `${approvedHead}^@`, `^${newBase}`]).catch(
    () => "",
  );
  const commits = listed.split("\n").filter(Boolean);
  const under = new Set(commits);
  const own = (tasks.changeFor(record.id)?.versions ?? []).filter(({ head }) => under.has(head));
  const versions = new Set<string>();
  for (const { taskId, head } of tasks.changesAt(record.repoId, commits)) {
    if (taskId === record.id || versions.has(head) || !goesInByItself(tasks, taskId, head))
      continue;
    const carried = await Promise.all(own.map((version) => holds(repoDir, head, version.head)));
    if (!carried.includes(true)) versions.add(head);
  }
  return [...versions];
}

/**
 * Whether `head` is a version of a task's own change that goes in, or went
 * in, on a merge approval of its own: one was given at any of its versions,
 * as each version's record keeps it after the approval ends, and the task did
 * not close without its work merging. A task that did may have handed its
 * work to the change built on it.
 */
function goesInByItself(tasks: TaskService, taskId: string, head: string): boolean {
  const task = tasks.get(taskId);
  if (!task || (TaskService.isClosed(task) && !TaskGraph.workMerged(task))) return false;
  const versions = tasks.changeFor(taskId)?.versions ?? [];
  return (
    versions.some((version) => version.head === head) &&
    versions.some(({ consent }) => consent?.click || consent?.direction || consent?.carried)
  );
}

/**
 * The version an approved change was built on, which its own difference is
 * read from: the nearest of the `candidates` the approved head holds and
 * where the approved head and `newBase` meet - the one each of the others
 * is an ancestor of. Where the approved head and `newBase` meet stands
 * alone when no candidate is held, or when two held ones are on separate
 * lines, since no one of them is then the change's own base. A version of
 * another task (`stackedOn`, `stackedOnVersions`) is the base instead when it
 * holds that one and each other of them.
 */
export async function approvedChangeBase(
  repoDir: string,
  approvedHead: string,
  newBase: string,
  candidates: readonly string[] = [],
  stackedOn: readonly string[] = [],
): Promise<string> {
  const meet = await git(repoDir, ["merge-base", approvedHead, newBase]);
  const recorded = await nearestHeld(repoDir, approvedHead, meet, candidates);
  return nearestHeld(repoDir, approvedHead, recorded, stackedOn);
}

/** The one of `from` and the `candidates` that `head` holds which each of the others is an ancestor of; else `from`. */
async function nearestHeld(
  repoDir: string,
  head: string,
  from: string,
  candidates: readonly string[],
): Promise<string> {
  if (!candidates.length) return from;
  // A candidate `from` already holds is never the nearest and never keeps another from it, so
  // one read of what `head` adds over `from` answers for every candidate: two weeks of ended
  // batches name hundreds, and a git process for each would hold the declaration up.
  const added = new Set((await git(repoDir, ["rev-list", head, `^${from}`])).split("\n"));
  const held = [from, ...candidates.filter((sha) => added.has(sha))];
  for (const sha of held) {
    let nearest = true;
    for (const other of held)
      if (other !== sha && !(await holds(repoDir, sha, other))) {
        nearest = false;
        break;
      }
    if (nearest) return sha;
  }
  return from;
}
