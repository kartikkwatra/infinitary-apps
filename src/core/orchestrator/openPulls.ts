import { deliveryForRecord, opensPullRequest } from "@shared/repos";
import { branchWorkGoesInto } from "@shared/workingBranch";
import type { TaskRecord } from "../storage/taskRecords";
import type { ChangeContext } from "./changeContext";
import { checkedOutBranch } from "./changePublication";
import { publicationRepo } from "./publicationRepo";
import type { SettleServiceHost } from "./settleHost";

/** `unread` names each branch the host could not answer for, so one may still be open from it. */
export type OpenPulls = { open: { number: number; branch: string }[]; unread: string[] };

/**
 * The pull requests the host holds open from the task's own branches, asked
 * by branch, so one its record never named or lost the number of still counts
 * (#3599; docs/forge.md, "A requested merge"). The branch its working copy
 * has checked out counts too, unless it is another task's or one work goes
 * into. The project's open batch is the batch's, whichever task is on it.
 */
export async function readOpenPulls(context: ChangeContext, taskId: string): Promise<OpenPulls> {
  const { options } = context;
  const record = options.tasks.get(taskId);
  const repo = record?.repoId ? options.repos.get(record.repoId) : undefined;
  if (!record?.branch || !repo || !opensPullRequest(deliveryForRecord(record, repo.delivery, repo)))
    return { open: [], unread: [] };
  const forge = options.forgeFor(publicationRepo(record, repo));
  const branches = new Set([
    record.branch,
    ...(record.delivery?.formerBranches ?? []).map((former) => former.branch),
    ...(record.delivery?.mergeReviews ?? [])
      .filter((review) => review.opened && (review.repoId ?? record.repoId) === record.repoId)
      .map((review) => review.branch),
  ]);
  const checkedOut = await checkedOutBranch(options, record).catch(() => undefined);
  if (
    checkedOut &&
    !branches.has(checkedOut) &&
    checkedOut !== branchWorkGoesInto(record, repo) &&
    checkedOut !== repo.workingBranch?.trim() &&
    !options.tasks.starts.branchSavedByAnother(record.repoId, checkedOut, record.id) &&
    checkedOut !== (await forge.defaultBranch().catch(() => undefined))
  )
    branches.add(checkedOut);
  const found: OpenPulls = { open: [], unread: [] };
  const read = await Promise.all(
    [...branches].map(async (branch) => ({
      branch,
      change: await forge.changeFor(branch).catch(() => undefined),
    })),
  );
  for (const { branch, change } of read) {
    if (change === undefined) found.unread.push(branch);
    else if (change?.number !== undefined && change.number !== repo.batch?.open?.number)
      found.open.push({ number: change.number, branch });
  }
  return found;
}

/** The settle owners' read of them: a read that failed whole leaves the task's own branch unread. */
export async function openPullsOf(
  host: Pick<SettleServiceHost, "openPulls">,
  record: TaskRecord,
): Promise<OpenPulls> {
  if (!host.openPulls || !record.branch) return { open: [], unread: [] };
  return host.openPulls(record.id).catch(() => ({ open: [], unread: [record.branch] }));
}
