import { formatList } from "@shared/i18n/format";
import { type Said, said } from "@shared/i18n/said";
import { type KeptPullReview, reviewerHandle } from "@shared/pullReview";
import type { TaskDelivery } from "../storage/taskRecords";

/** What Send for review only does with an existing draft, as the Approval state says it. */
export function draftOnlyWords(review: NonNullable<TaskDelivery["draftHandoff"]>): Said {
  if (!review?.asks) return said("draftOnlyRecipientsUnknown");
  if (!review.asks.length) return said("settleApprovalDraftNoOne");
  const who = formatList([...new Set(review.asks.map(reviewerHandle))]);
  return review.eligible ? said("draftOnlyEligible", { who }) : said("draftOnlyAsks", { who });
}

/**
 * What the merge click does with the crew's review draft, as the Approval
 * state says it: who the host would ask, code owners marked, or who its
 * rules let approve where it asks no one by itself; that no one would be
 * asked, so the captain may name someone; or, when the host could
 * not say, only that it sends it. A sign-in the host lets merge past the
 * review merges at once, as a draft already approved does. With the
 * project's switch off since the draft was opened, only the host's own rules
 * can still hold it.
 */
export function draftApprovalWords(review: KeptPullReview | undefined, gateOn: boolean): Said {
  if (review?.signInMaySkip) return said("settleApprovalDraftSignInMaySkip");
  if (!gateOn) return said("settleApprovalDraftSwitchOff");
  if (review?.projectRule && review.state === "approved")
    return said("settleApprovalDraftApproved");
  const asks = review?.asks;
  if (!asks) return said("settleApprovalDraftUnknown");
  if (asks.length === 0) return said("settleApprovalDraftNoOneWaits");
  const handles = [...new Set(asks.map(reviewerHandle))];
  if (review?.asksEligible)
    return said("settleApprovalDraftEligible", { who: formatList(handles) });
  const owners = [...new Set(asks.filter((item) => item.codeOwner).map(reviewerHandle))];
  const who = formatList(handles);
  if (owners.length === 0) return said("settleApprovalDraftAsks", { who });
  if (owners.length === handles.length) return said("settleApprovalDraftAsksOwners", { who });
  return said("settleApprovalDraftAsksSomeOwners", { who, owners: formatList(owners) });
}
