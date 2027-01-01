import type { BatchNameFiles } from "@shared/batchNames";
import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import type { CoreServices } from "../coreServices";

type NameServices = Pick<CoreServices, "repos" | "batchNames">;

/** `inf:repos:batch-name-files`: which files name the batch branch name in use, for a name the project can take. */
export async function batchNameFiles(
  services: NameServices,
  repoId: string,
  name: string,
): Promise<BatchNameFiles> {
  await services.repos.checkDetails(repoId, { batchBranch: name });
  return services.batchNames.files(repoId, name);
}

/** Saves a project's changes, its batch branch name through the rules it follows and the rest through `saveRest`. */
export async function saveWithBatchName(
  services: NameServices,
  repoId: string,
  changes: RepoPolicyPatch,
  saveRest: (rest: RepoPolicyPatch) => Promise<RepoView>,
): Promise<RepoView> {
  const { batchBranch, batchBranchRules, ...rest } = changes;
  if (batchBranch === undefined) return saveRest(rest);
  // Read before anything is saved, so a refused name leaves the rest unsaved too.
  const saveName = await services.batchNames.prepare(repoId, { batchBranch, batchBranchRules });
  if (Object.keys(rest).length > 0) await saveRest(rest);
  return await saveName();
}
