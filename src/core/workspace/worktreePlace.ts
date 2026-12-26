import { access } from "node:fs/promises";
import { git, isGitRepo } from "./git";
import { readBranchHead } from "./reviewRevision";
import { copyToTakeBack, detachedOnBranch } from "./worktreePool";

/**
 * What the folder `cwd` means for a task's working copy made there on
 * `branch` (`createTaskWorktree`), read without changing it: `free` with
 * nothing there; `clear` with a folder that is no git repository, which
 * goes; `reuse` with a working copy already on `branch`, or for a start
 * at a commit detached on its commit (`detachedOnBranch`, checked out on it
 * again by `attach`), whose branch and files go to `moveTo`, `at`'s commit,
 * when it is still idle at `previousHead`; `take` with a copy a quit left at the task's `own`
 * path before its branch switch, which switches losing nothing
 * (`copyToTakeBack`); else `refused`: the copy has
 * `edits` or other `commits`, or the folder holds `other` work.
 */
export async function worktreePlace(
  repo: string,
  cwd: string,
  branch: string,
  at: { headSha: string; previousHead?: string } | undefined,
  own: boolean,
): Promise<
  | { place: "free" | "clear"; refused?: undefined }
  | { place: "reuse"; attach?: boolean; moveTo?: string; refused?: undefined }
  | { place: "take"; source: "pool" | "new"; refused?: undefined }
  | { refused: "edits" | "commits" | "other"; place?: undefined }
> {
  const attach = !(await isMatchingWorktree(cwd, branch));
  if (!attach || (at && (await present(cwd)) && (await detachedOnBranch(cwd, repo, branch)))) {
    if (!at) return { place: "reuse" };
    const head = await readBranchHead(repo, branch);
    if (await git(cwd, ["status", "--porcelain"])) return { refused: "edits" };
    if (head === at.headSha) return { place: "reuse", attach };
    if (!at.previousHead || head !== at.previousHead) return { refused: "commits" };
    return { place: "reuse", attach, moveTo: at.headSha };
  }
  if (!(await present(cwd))) return { place: "free" };
  const source = own ? await copyToTakeBack(cwd, repo) : null;
  if (source) return { place: "take", source };
  if (at || (await isGitRepo(cwd))) return { refused: "other" };
  return { place: "clear" };
}

export async function isMatchingWorktree(cwd: string, branch: string): Promise<boolean> {
  if (!(await present(cwd))) return false;
  try {
    return (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])) === branch;
  } catch {
    return false;
  }
}

function present(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
