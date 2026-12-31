/**
 * A project's batch branch name (docs/forge.md, "A project's batch branch name"): the text every
 * new batch's branch starts with, then a code that makes each batch's branch its own. The home
 * refuses a name Git takes no branch for or that clashes with a branch there
 * (`src/core/workspace/batchBranchCheck.ts`); a batch keeps the branch it opened with, so its
 * record, never this setting, says which branches are batches.
 */

/** The batch branch name of a project that set none. */
export const BATCH_BRANCH_PREFIX = "infinitary-batch/";

/**
 * Longest batch branch name a project can set: GitHub refuses a ref longer than 255 bytes, of
 * which `refs/heads/` takes 11 and the code at a batch branch's end 8.
 */
export const BATCH_BRANCH_NAME_MAX = 236;

/** A code as a batch's branch ends with, for a preview and a check to stand in for the real one. */
export const BATCH_CODE_EXAMPLE = "1a2b3c4d";

/** Four random bytes in hex: exactly this many characters end every batch's branch. */
const CODED = /^(.*)[0-9a-f]{8}$/s;

/** The text a project's next batch branch starts with. */
export function batchBranchName(repo: { batchBranch?: string }): string {
  return repo.batchBranch ?? BATCH_BRANCH_PREFIX;
}

/** The name a setting keeps: nothing for the app's own, so the project follows it. */
export function keptBatchBranchName(typed: string): string | undefined {
  const name = typed.trim();
  return name && name !== BATCH_BRANCH_PREFIX ? name : undefined;
}

/** The batch branch name a batch's `branch` was made from; undefined where no code ends it. */
export function batchNameOfBranch(branch: string): string | undefined {
  return CODED.exec(branch)?.[1];
}
