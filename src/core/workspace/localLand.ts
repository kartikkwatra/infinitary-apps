import * as m from "@shared/i18n/messages.generated";
import { defaultBranchName, resolveCommit } from "./changeReading";
import { git } from "./git";

/**
 * What a local land wrote: the commit the branch it went into stands at
 * now, and the one it stood at before. The land brought in every commit
 * `git rev-list from..sha` names, which for a fast-forward is more than
 * `sha` alone and for a merge commit equals what its first parent leaves
 * out (docs/project-files.md, "Which text runs").
 */
export type LocalLanding = { sha: string; from: string };

export type LocalConflict = { into: string; target: string; head: string; files: string[] };

export class LocalMergeConflict extends Error {
  constructor(readonly clash: LocalConflict) {
    super(
      // i18n-exempt: instructions for the agent preparing the story, never the Activity line.
      `Local merge conflict with ${clash.into} in ${JSON.stringify(clash.files)}. Bring the task branch up to date, resolve the conflict and commit before showing the merge card.`,
    );
  }
}

/** Git before 2.38 cannot read a merge tree without a common base argument.
 * Only the advisory read can be skipped: landing beside the folder needs a real tree. */
export async function checkLocalMergeTree(
  repoDir: string,
  into: string,
  target: string,
  head: string,
): Promise<void> {
  if (await isAncestor(repoDir, target, head)) return;
  try {
    await localMergeTree(repoDir, into, target, head);
  } catch (caught) {
    if ((caught as { code?: unknown }).code !== 129) throw caught;
  }
}

/** NUL separators keep a newline in a filename from naming two files. */
async function localMergeTree(
  repoDir: string,
  into: string,
  target: string,
  head: string,
): Promise<string> {
  try {
    const tree = await git(repoDir, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      target,
      head,
    ]);
    return tree.split("\0")[0] ?? "";
  } catch (caught) {
    const failure = caught as { code?: unknown; stdout?: unknown };
    if (failure.code !== 1) throw caught;
    const files = String(failure.stdout ?? "")
      .split("\0")
      .slice(1)
      .filter(Boolean);
    if (!files.length) throw caught;
    throw new LocalMergeConflict({ into, target, head, files });
  }
}

type MergeInput = {
  repoDir: string;
  branch: string;
  into: string;
  target: string;
  head: string;
  message: string;
};

export async function mergeInFolder(input: MergeInput): Promise<void> {
  const { repoDir, branch, into, target, head, message } = input;
  try {
    await git(repoDir, ["merge", "--no-ff", "-m", message, head]);
  } catch (caught) {
    // Older Git cannot preflight, and the branch can move after a read.
    // Aborting removes the unmerged entries that distinguish a conflict from a hook refusal.
    const files = await paths(repoDir, ["diff", "--name-only", "--diff-filter=U", "-z"]).catch(
      () => [],
    );
    await git(repoDir, ["merge", "--abort"]).catch(() => {});
    if (files.length) throw new LocalMergeConflict({ into, target, head, files });
    const said = caught instanceof Error ? caught.message : String(caught);
    throw new Error(
      `Merging ${branch} into ${into} hit a conflict; resolve it manually. ${firstGitError(said)}`,
    );
  }
}

// Keep the refusal short even when Git lists every conflicting hunk.
function firstGitError(message: string): string {
  const line = message
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith("CONFLICT") || entry.startsWith("error:"));
  return line ?? "";
}

/**
 * Lands `head` on the branch `into` of `repoDir` while the folder has
 * another branch checked out (INF-7250's finding 4), never touching the
 * folder's files: a fast-forward or a merge commit written with
 * `merge-tree` and `commit-tree`, and the branch moves only from `target`,
 * the commit read (`update-ref` with its old value), never forced. `check`
 * runs before each write, as the in-folder merge runs it. A conflict throws
 * the same words the in-folder merge does and moves nothing.
 */
export async function landBesideFolder(
  input: MergeInput & {
    check: () => void;
  },
): Promise<{ mode: "fast-forward" | "merge"; landed: LocalLanding }> {
  const { repoDir, branch, into, target, head } = input;
  // Moving a branch a working copy has checked out would leave that copy's
  // files behind its branch.
  const holder = await checkedOutAt(repoDir, into);
  if (holder)
    throw new Error(
      `${into} is checked out at ${holder}; switch that folder to another branch first.`,
    );
  const ref = `refs/heads/${into}`;
  // i18n-exempt: the reflog's line, read only through git.
  const reason = `infinitary: merge ${branch}`;
  input.check();
  if (await isAncestor(repoDir, target, head)) {
    await git(repoDir, ["update-ref", "-m", reason, ref, head, target]);
    return { mode: "fast-forward", landed: { sha: head, from: target } };
  }
  input.check();
  const tree = await localMergeTree(repoDir, into, target, head);
  const commit = await git(repoDir, [
    "commit-tree",
    tree,
    "-p",
    target,
    "-p",
    head,
    "-m",
    input.message,
  ]);
  await git(repoDir, ["update-ref", "-m", reason, ref, commit, target]);
  return { mode: "merge", landed: { sha: commit, from: target } };
}

/**
 * The branch a local merge lands in (`landTaskWork`): the working branch when
 * one is set, else the host default when it is a local branch here, else the
 * checked-out branch; empty on a detached HEAD with neither.
 */
export async function landingBranch(
  repoDir: string,
  workingBranch?: string | null,
): Promise<string> {
  const configured = workingBranch?.trim();
  if (configured) {
    if (!(await resolveCommit(repoDir, `refs/heads/${configured}`)))
      throw new Error(m.projectsWorkingBranchMissing({ branch: configured }));
    return configured;
  }
  const named = await defaultBranchName(repoDir);
  if (await resolveCommit(repoDir, `refs/heads/${named}`)) return named;
  return git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
}

/**
 * The head of `branch` once it is in `into`, merged there by hand or by a
 * local merge; undefined while it is not, or when either cannot be read.
 */
export async function headLandedIn(
  repoDir: string,
  branch: string,
  into: string,
): Promise<string | undefined> {
  if (!into) return undefined;
  const ref = `refs/heads/${branch}^{commit}`;
  const head = await git(repoDir, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "");
  return head && (await isAncestor(repoDir, head, `refs/heads/${into}`)) ? head : undefined;
}

/**
 * Refuses a merge into the folder's own checked-out branch while the folder
 * holds work the merge could lose: an edit to a tracked file, or an
 * untracked file where the branch adds a file - the same path, or a folder
 * and a file under one name (#1135). Every other untracked file stays where
 * it is, as git's own merge leaves it; an ignored one git may replace, so it
 * never refuses. The words keep the tracked-edit refusal's opening, which
 * the feed's plain line reads, and name the clashing files.
 */
export async function requireFolderTakesMerge(
  repoDir: string,
  base: string,
  head: string,
): Promise<void> {
  if (await git(repoDir, ["status", "--porcelain", "--untracked-files=no"]))
    throw new Error("The repository has uncommitted changes; commit or stash them first.");
  const untracked = await paths(repoDir, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.length === 0) return;
  const added = await paths(repoDir, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    "-z",
    base,
    head,
  ]);
  // A folder that ignores case, as macOS's does by default, cannot hold two
  // names that differ only in case, so git refuses the merge over either.
  const folded =
    (await git(repoDir, ["config", "--bool", "core.ignorecase"]).catch(() => "")) === "true";
  const key = (path: string) => (folded ? path.toLowerCase() : path);
  const adds = added.map(key);
  const clash = (path: string) =>
    adds.some((add) => add === path || add.startsWith(`${path}/`) || path.startsWith(`${add}/`));
  const inTheWay = untracked.filter((path) => clash(key(path)));
  if (inTheWay.length === 0) return;
  const named = inTheWay.slice(0, 5).join(", ");
  const more = Math.max(0, inTheWay.length - 5);
  throw new Error(
    `The repository has uncommitted changes: the merge would overwrite untracked ${named}${more ? ` and ${more} more` : ""}; move or commit them first.`,
  );
}

async function paths(repoDir: string, args: string[]): Promise<string[]> {
  return (await git(repoDir, args, { trim: false })).split("\0").filter(Boolean);
}

/**
 * The folder of a working copy of `repo` that has `branch` checked out, or
 * undefined when none does. The project's own folder counts too: it reaches
 * here only on another branch, so holding `branch` now means the person
 * switched it during the merge.
 */
async function checkedOutAt(repo: string, branch: string): Promise<string | undefined> {
  const list = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  const held = `refs/heads/${branch}`;
  for (const entry of list.split("\n\n")) {
    const lines = entry.split("\n");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (path && lines.some((line) => line.startsWith("branch ") && line.slice(7) === held))
      return path;
  }
  return undefined;
}

async function isAncestor(repo: string, ancestor: string, descendant: string): Promise<boolean> {
  return git(repo, ["merge-base", "--is-ancestor", ancestor, descendant]).then(
    () => true,
    () => false,
  );
}
