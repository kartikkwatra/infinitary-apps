import { BATCH_CODE_EXAMPLE, batchNameOfBranch } from "@shared/batchBranchName";
import type { BatchRecord } from "@shared/batches";
import * as m from "@shared/i18n/messages.generated";
import { isBatchBranch } from "../batches/leftovers";
import { branchesWhereProjectLives } from "./branchWhereProjectLives";
import { gitRefusal, TASK_BRANCH_PREFIX, TITLE_BRANCH_PREFIX } from "./taskBranches";

/**
 * Why a project cannot take a batch branch name (docs/forge.md, "A project's batch branch
 * name"), in the words Settings shows beside the field and the first mate's change answers.
 */

/** Why Git or the app's own task branches leave no branch for a batch under `name`. */
export function batchBranchNameRefusal(name: string): string | undefined {
  if (gitRefusal(`${name}${BATCH_CODE_EXAMPLE}`))
    return m.settingsProjectsBatchBranchInvalid({ name });
  // `inf` is refused with `inf/batch-`: every task branch there would start with it too.
  const tasks = [TITLE_BRANCH_PREFIX, TASK_BRANCH_PREFIX].find(
    (own) => name.startsWith(own) || own.startsWith(name),
  );
  return tasks && m.settingsProjectsBatchBranchTasks({ start: tasks });
}

/**
 * Why `name` clashes with one of `branches`: Git keeps no branch under one that exists, and a
 * name others' branches already start with would leave nobody able to tell a batch's branch from
 * theirs. A branch that itself reads as a batch's under that name does not clash, since another
 * person may batch here under the same one, nor does a batch's branch that `record` names, so a
 * project can shorten `acme/batch-` to `acme/`.
 */
export function batchBranchClash(
  name: string,
  branches: Iterable<string>,
  record?: BatchRecord,
): string | undefined {
  for (const branch of branches) {
    if (name.startsWith(`${branch}/`)) return m.settingsProjectsBatchBranchBlocked({ branch });
    const batches = batchNameOfBranch(branch) === name || isBatchBranch(branch, record);
    if (branch.startsWith(name) && !batches) return m.settingsProjectsBatchBranchShared({ branch });
  }
  return undefined;
}

/**
 * `batchBranchClash` against the branches where the project lives and `taskBranches`, those of
 * its tasks, which may not be there yet. Branches that cannot be read refuse the name, since
 * nothing then says it is free.
 */
export async function batchBranchRefusal(input: {
  name: string;
  path: string;
  taskBranches: readonly string[];
  /** The project's own batch record, whose branches are its batches'. */
  record: BatchRecord | undefined;
}): Promise<string | undefined> {
  const refused = batchBranchNameRefusal(input.name);
  if (refused) return refused;
  const there = await branchesWhereProjectLives(input.path).catch(() => undefined);
  if (!there) return m.settingsProjectsBatchBranchUnread();
  return batchBranchClash(input.name, [...there, ...input.taskBranches], input.record);
}
