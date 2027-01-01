import type { PlanPart } from "@shared/planParts";
import {
  deliveryForRecord,
  opensPullRequest,
  type RepoDelivery,
  type RepoView,
} from "@shared/repos";
import { isWorkingBranchName } from "@shared/workingBranch";
import { pushRef } from "../batches/combine";
import { isBatchBranch } from "../batches/leftovers";
import type { IntoChecker } from "../pi/crewTools";
import { type PartBranch, type PlanBranches, partRepoId } from "../tasks/planChain";
import type { TaskService } from "../tasks/taskService";
import {
  branchWhereProjectLives,
  commitWhereProjectLives,
  makeLocalBranch,
} from "../workspace/branchWhereProjectLives";
import { gitFailure } from "../workspace/git";
import { branchProjectMergesInto, type HostDefaultBranch } from "./projectBranch";

// i18n-exempt: served to the first mate's tool, never shown to a person
export const INTO_PERSONAL_REFUSAL =
  "into does not apply to the personal workspace, which builds in place on no branch of its own. Leave into out.";

/** What the tool call keeps of an `into` the first mate wrote, or why it refuses it. */
export type IntoCheck =
  | { refused: string }
  | {
      into?: string;
      note?: string;
      /** The branch is not there yet and may be made: the project's own, which it is made from. */
      newFrom?: string;
    };

/**
 * Checks the branch a task starts from and its change goes into, as the
 * first mate wrote it on create_task, spawn_crewmate or update_task
 * (docs/forge.md, "A task's own branch"). It refuses a task with no project
 * or on the personal workspace, a name git takes as no branch, one of the
 * project's batch branches, the task's own branch, and a branch that is not
 * where the project lives. A branch that is already the project's own is
 * kept as nothing, so the task follows its project and still batches; while
 * that branch cannot be read, any name is refused, since keeping the
 * project's own would take the work out of its batches. Work that merges
 * locally is checked against the folder, where its merge lands. An empty
 * name clears it.
 */
export async function checkTaskInto(input: {
  into: string;
  repo: RepoView | undefined;
  /** The task's own branch, as written or as it already is, when it has one. */
  ownBranches?: readonly (string | undefined)[];
  /** How the work ships, when that differs from its project. */
  delivery?: RepoDelivery;
  hostDefault?: HostDefaultBranch;
  /** A branch that is not there answers `newFrom` instead of a refusal, for a plan that makes it. */
  mayBeNew?: boolean;
}): Promise<IntoCheck> {
  const into = input.into.trim();
  if (!into) return {};
  const repo = input.repo;
  if (!repo)
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into needs a project: a task with none has no branch where a project lives to start from. Pass repo_id, or leave into out.`,
    };
  if (repo.kind === "personal") return { refused: INTO_PERSONAL_REFUSAL };
  if (!isWorkingBranchName(into))
    // i18n-exempt: served to the first mate's tool, never shown to a person
    return { refused: `into "${into}" is not a branch name git takes.` };
  if (isBatchBranch(into, repo.batch))
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into "${into}" is one of the branches the app keeps for its batches; work never goes into one.`,
    };
  const taskBranches = input.ownBranches?.map((name) => name?.trim()).filter(Boolean) ?? [];
  if (taskBranches.includes(into))
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into "${into}" is this task's own branch, where its change is made; name the branch its change goes into.`,
    };
  const local = !opensPullRequest(input.delivery ?? repo.delivery);
  let found: boolean;
  try {
    found = await branchWhereProjectLives(repo.path, into, local);
  } catch (caught) {
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into "${into}" could not be looked up where ${repo.name} lives, so nothing says whether it is there: ${gitFailure(caught)}. Try again.`,
    };
  }
  // An origin that cannot be read here cannot be fetched by the start either, which then keeps to the folder.
  if (!found && local && (await branchWhereProjectLives(repo.path, into).catch(() => false)))
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into "${into}" is on origin and not in ${repo.name}'s folder, where this work merges on this computer. Have the branch made in the folder first, or name one that is there.`,
    };
  let own: string | undefined;
  if (found || input.mayBeNew)
    try {
      own = await branchProjectMergesInto(repo, local, input.hostDefault);
    } catch (caught) {
      return {
        // i18n-exempt: served to the first mate's tool, never shown to a person
        refused: `${repo.name}'s own branch could not be read, so nothing says ${found ? `whether into "${into}" is that branch` : `what the new branch "${into}" is made from`}: ${gitFailure(caught)}. Try again.`,
      };
    }
  if (!found) {
    if (own && own !== into) return { into, newFrom: own };
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      refused: `into "${into}" is not a branch where ${repo.name} lives. Name a branch that is there, or have it made there first; leaving into out sends the work into the project's own branch instead.`,
    };
  }
  if (own === into)
    return {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      note: `${into} is already ${repo.name}'s branch, so the task follows its project and nothing was kept for into.`,
    };
  return { into };
}

/**
 * The tool calls' own-branch check: it finds the task's project - the task
 * an edit changes, the project named on the call, else the named parent's -
 * and checks `into` there.
 */
export function intoChecker(deps: {
  /** Required, so a caller cannot fall back to the folder's old default by leaving it out. */
  hostDefault: HostDefaultBranch | undefined;
  repos: { get(id: string): RepoView | undefined };
  tasks: {
    resolve(ref: string):
      | {
          repoId: string | null;
          branch?: string | null;
          shape?: ({ branch?: string } & Parameters<typeof deliveryForRecord>[0]["shape"]) | null;
        }
      | undefined;
  };
}): IntoChecker {
  return async (input) => {
    const record = input.task ? deps.tasks.resolve(input.task) : undefined;
    const parent = !record && input.parent ? deps.tasks.resolve(input.parent) : undefined;
    const repoId = record ? record.repoId : (input.repoId ?? parent?.repoId ?? null);
    const repo = repoId ? deps.repos.get(repoId) : undefined;
    const delivery =
      input.delivery === undefined && record
        ? deliveryForRecord(record, repo?.delivery)
        : (input.delivery ?? undefined);
    return checkTaskInto({
      into: input.into,
      repo,
      ...(delivery ? { delivery } : {}),
      ownBranches: [input.branch, record?.shape?.branch, record?.branch ?? undefined],
      hostDefault: deps.hostDefault,
    });
  };
}

type PlanRecords = {
  tasks: Pick<TaskService, "get">;
  repos: { get(id: string): RepoView | undefined; list(): RepoView[] };
  hostDefaultBranch?: HostDefaultBranch;
};

/**
 * Every branch a plan's parts name, checked where each part's project lives,
 * by part id (docs/task-graph.md, "A part's branch"): on the plan card
 * before it goes up, and again as the plan starts, when `make` creates each
 * one declared new. `declared` is the whole declaration, so a branch one
 * part says is new is new for every part that names it, one that part's drop
 * left behind included. Any branch that cannot be used refuses them all, so
 * no part falls back to its project's own.
 */
export async function checkPlanBranches(
  { tasks, repos, hostDefaultBranch }: PlanRecords,
  planId: string,
  parts: readonly PlanPart[],
  make?: { declared: readonly PlanPart[] },
): Promise<PlanBranches | { refused: string }> {
  const planRepo = tasks.get(planId)?.repoId ?? undefined;
  const repoOf = (part: PlanPart) => partRepoId(repos, part, planRepo);
  const placeOf = (part: PlanPart) => `${repoOf(part)}\0${part.into}`;
  const saidNew = new Set(
    (make?.declared ?? parts)
      .concat(parts)
      .flatMap((part) => (part.into_new ? [placeOf(part)] : [])),
  );
  const checked = new Map<string, IntoCheck>();
  const branches = new Map<string, PartBranch>();
  for (const part of parts) {
    if (!part.into) continue;
    const repoId = repoOf(part);
    const repo = repoId ? repos.get(repoId) : undefined;
    const place = placeOf(part);
    const isNew = saidNew.has(place);
    const check =
      checked.get(place) ??
      (await checkTaskInto({
        into: part.into,
        repo,
        mayBeNew: true,
        hostDefault: hostDefaultBranch,
      }));
    checked.set(place, check);
    // i18n-exempt: served to the model that declares or starts the plan, never shown to a person
    if ("refused" in check) return { refused: `part ${part.id}: ${check.refused}` };
    if (check.newFrom && !isNew)
      return {
        // i18n-exempt: served to the model that declares or starts the plan, never shown to a person
        refused: `part ${part.id}: into "${part.into}" is not a branch where ${repo?.name} lives. Name one that is there, or, when the plan makes this branch, add into_new true: starting the plan then makes it from ${check.newFrom}.`,
      };
    if (!check.newFrom && isNew && !make)
      return {
        // i18n-exempt: served to the model that declares or starts the plan, never shown to a person
        refused: `part ${part.id}: into_new says "${part.into}" is a new branch, but it is already where ${repo?.name} lives. Leave into_new out to go into the one that is there, or give the new branch another name.`,
      };
    branches.set(part.id, {
      named: part.into,
      repoId,
      ...(check.into ? { into: check.into } : {}),
      ...(check.newFrom ? { newFrom: check.newFrom } : {}),
    });
  }
  if (!make) return branches;
  const made = new Set<string>();
  for (const { repoId, into, newFrom } of branches.values()) {
    const repo = repoId ? repos.get(repoId) : undefined;
    if (!repo || !into || !newFrom || made.has(`${repoId}\0${into}`)) continue;
    made.add(`${repoId}\0${into}`);
    try {
      await makeBranch(repo, into, newFrom);
    } catch (caught) {
      return {
        // i18n-exempt: served to the model that declares or starts the plan, never shown to a person
        refused: `the new branch "${into}" could not be made from ${newFrom} where ${repo.name} lives: ${gitFailure(caught)}.`,
      };
    }
  }
  return branches;
}

/**
 * Makes `branch` where the project's work merges, at the newest `from`
 * there: on its host, or in the folder for a project with local merges. The
 * send only ever creates, so a branch someone made meanwhile keeps its
 * commits and is the one the work goes into.
 */
async function makeBranch(repo: RepoView, branch: string, from: string): Promise<void> {
  const { path } = repo;
  const local = !opensPullRequest(repo.delivery);
  const source = await commitWhereProjectLives(path, from, local);
  try {
    if (source.remote)
      await pushRef({ repoDir: path, ref: `refs/heads/${branch}`, head: source.commit });
    else await makeLocalBranch(path, branch, source.commit);
  } catch (caught) {
    if (!(await branchWhereProjectLives(path, branch, local).catch(() => false))) throw caught;
  }
}

/**
 * The brief's line for a task with its own branch (docs/forge.md, "A task's
 * own branch"): where it started, what it is brought up to date with and
 * what its change is offered onto. A change going into a branch other than
 * the project's own also hears that it ships alone.
 */
export function renderIntoLine(input: { into: string; alone: boolean }): string {
  // i18n-exempt: served to the crewmate in its brief, stays English
  return `Your work goes into \`${input.into}\`, the branch set for this task: your working copy started there, bring your branch up to date with it, and offer your change onto it, never onto the project's own branch.${input.alone ? " Your change opens its own pull request onto it and merges alone at the captain's click, never in a batch." : ""}`;
}
