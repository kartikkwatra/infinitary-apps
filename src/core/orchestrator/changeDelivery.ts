import { ChangeChecks } from "./changeChecks";
import { ChangeContext, type ChangeDeliveryOptions } from "./changeContext";
import { ChangeMerge } from "./changeMerge";
import { ChangePublication } from "./changePublication";
import { CheckChangeTool } from "./checkChangeTool";
import { sendDraftOnly } from "./draftHandoff";
import { DraftReadiness } from "./draftReadiness";
import { MergeCardSteps } from "./mergeCardSteps";
import { MergeReviews } from "./mergeReviews";
import { type OpenPulls, readOpenPulls } from "./openPulls";
import { PullComments } from "./pullComments";
import type { SettleServiceHost } from "./settleHost";

/**
 * A task's change where the project lives, by owner: its checks read, its
 * merge sent, the captain's merge reviews prepared and sent, the crewmate's
 * check_change, and the change story published with the change opened.
 * Every owner shares one context: the task, project and forge it acts on.
 */
export type ChangeDelivery = {
  checks: ChangeChecks;
  merges: ChangeMerge;
  reviews: MergeReviews;
  sendDraftOnly: (taskId: string, cardId: string, offerId: string, round: string) => Promise<void>;
  settleHooks: Pick<SettleServiceHost, "mergePullRequest" | "removeQueuedApproval" | "mergeReview">;
  /** The pull requests open from the task's own branches (`SettleServiceHost.openPulls`). */
  openPulls: (taskId: string) => Promise<OpenPulls>;
  checkTool: CheckChangeTool;
  publication: ChangePublication;
  /** show_merge_card's steps up to the card: the story, the push, the proof and the publication. */
  mergeCard: MergeCardSteps;
  /** New comments on a task's or a batch's pull request (docs/forge.md, "Comments on a pull request"). */
  comments: PullComments;
};

export function createChangeDelivery(options: ChangeDeliveryOptions): ChangeDelivery {
  options.repos.onAddressChange((former, next) => {
    if (former.origin)
      options.tasks.delivery.retirePresentationsAtOrigin(former.id, former.origin, next);
  });
  const context = new ChangeContext(options);
  const readiness = new DraftReadiness(context);
  const checks = new ChangeChecks(context, readiness);
  const merges = new ChangeMerge(context, checks);
  const reviews = new MergeReviews(context, checks, merges);
  const publication = new ChangePublication(context, checks, readiness);
  options.presentations?.startingCommitsFrom((taskId, base, head) =>
    publication.startingCommit(taskId, base, head),
  );
  return {
    checks,
    merges,
    reviews,
    sendDraftOnly: sendDraftOnly.bind(null, context),
    settleHooks: {
      mergePullRequest: merges.merge.bind(merges),
      removeQueuedApproval: merges.removeQueuedApproval.bind(merges),
      mergeReview: reviews.mergeReview.bind(reviews),
    },
    openPulls: readOpenPulls.bind(null, context),
    checkTool: new CheckChangeTool(context, checks, reviews),
    publication,
    mergeCard: new MergeCardSteps(context, publication),
    comments: new PullComments(context, () => options.commentsWatched?.() === true),
  };
}
