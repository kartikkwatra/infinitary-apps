import type { RepoView } from "@shared/repos";
import { defaultBranchName } from "../workspace/changeReading";
import { landingBranch } from "../workspace/localLand";

/** The default branch the project's host names now. */
export type HostDefaultBranch = (repo: RepoView) => Promise<string>;

/**
 * The branch a project's changes merge into, as the merge itself resolves
 * it: where a `local` merge lands (`landingBranch`), else its working
 * branch, else the default the host names now. The folder's own
 * `origin/HEAD` is no answer where a host is, since a clone keeps the
 * default it was made with after the host's changes.
 */
export async function branchProjectMergesInto(
  repo: RepoView,
  local: boolean,
  hostDefault: HostDefaultBranch = (at) => defaultBranchName(at.path),
): Promise<string | undefined> {
  if (local) return (await landingBranch(repo.path, repo.workingBranch)) || undefined;
  return repo.workingBranch?.trim() || (await hostDefault(repo)) || undefined;
}
