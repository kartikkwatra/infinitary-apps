import { z } from "zod";

/**
 * Whether a pull request still needs a person's review before its host lets
 * it merge, as the host says it (docs/forge.md, "A review the host
 * requires"): `required` an approval the branch's rules ask for has not
 * come; `changes-requested` a reviewer asked for changes; `approved` the
 * review the rules ask for is given; `none` no review holds the merge;
 * `unknown` the host could not say. Unknown never reads as none.
 */
export const PULL_REVIEW_STATES = [
  "required",
  "changes-requested",
  "approved",
  "none",
  "unknown",
] as const;
export type PullReviewState = (typeof PULL_REVIEW_STATES)[number];

/**
 * One person or team a review waits on or heard from, by the handle the host
 * names them by (`alice`, a team's `acme/web-owners`); `codeOwner` when the
 * host asked them as a code owner.
 */
export const pullReviewerSchema = z.strictObject({
  name: z.string().min(1),
  team: z.literal(true).optional(),
  codeOwner: z.literal(true).optional(),
});
export type PullReviewer = z.infer<typeof pullReviewerSchema>;

/**
 * Who approved a pull request, whose newest review asks for changes, and who
 * was asked and has not approved, as the host lists them.
 */
export type PullApprovals = {
  by: PullReviewer[];
  changesBy: PullReviewer[];
  asked?: PullReviewer[];
};

/** The review fact a forge reads with a pull request. */
export const pullReviewSchema = z.strictObject({
  state: z.enum(PULL_REVIEW_STATES),
  /** Who the host asked and has not answered yet. */
  waitsOn: z.array(pullReviewerSchema).optional(),
  /** Whose newest review asks for changes. */
  changesBy: z.array(pullReviewerSchema).optional(),
  /**
   * The host lets the signed-in account merge without this review, as an
   * administrator under rules that allow it: the captain's click merges at
   * once, so the card offers a plain merge and says so (INF-8780 f1, the
   * captain's answer).
   */
  signInMaySkip: z.literal(true).optional(),
  /**
   * For a draft: who marking it ready would ask for a review, as its host
   * says it would (docs/forge.md, "A project whose merges need a review"):
   * GitHub's code owners for the changed files, Bitbucket's default
   * reviewers, or GitLab's eligible approvers (`asksEligible`).
   * Empty when the host would ask no one; absent when it could not say,
   * which never reads as no one.
   */
  asks: z.array(pullReviewerSchema).optional(),
  /**
   * `asks` names who the host's rules let approve (GitLab's eligible
   * approvers), not people marking it ready would request a review from.
   */
  asksEligible: z.literal(true).optional(),
  /**
   * The project's own rule holds it, its host's does not: the crew's review
   * draft in a project whose merges need a review waits for an approval the
   * app reads itself, whatever the host requires (docs/forge.md, "A project
   * whose merges need a review").
   */
  projectRule: z.literal(true).optional(),
});
export type PullReview = z.infer<typeof pullReviewSchema>;

/** The review fact as a task's delivery keeps it: read on `head`, at `at`. */
export const keptPullReviewSchema = pullReviewSchema.extend({
  number: z.number().int().positive(),
  head: z.string().min(1),
  at: z.number(),
});
export type KeptPullReview = z.infer<typeof keptPullReviewSchema>;

/**
 * The crew's pull request a project's review rule opened as a draft
 * (docs/forge.md, "A project whose merges need a review"): `draft` as its
 * host last read it; `sent` the one ready step an approved merge made, at
 * the version and under the approval that made it, with who the host then
 * asked, kept from the moment it went out.
 */
export type ReviewDraft = {
  number: number;
  draft: boolean;
  sent?: {
    head: string;
    at: number;
    approval: string;
    asked?: PullReviewer[];
    /**
     * Kept from the moment the ready request goes out until its answer is
     * read: a send whose answer never came is never sent again under the
     * same approval, since the host may have marked it ready.
     */
    unanswered?: true;
  };
};

/**
 * Whether the merge card offers the crew's review draft: the task's own pull
 * request, a draft as its host last read it. One a person returned to a
 * draft after an approved merge sent it is offered again: only a new click
 * marks it ready again.
 */
export function offersReviewDraft(
  delivery: { reviewDraft?: ReviewDraft; prNumber?: number } | null | undefined,
): boolean {
  const draft = delivery?.reviewDraft;
  return !!draft && draft.draft && draft.number === delivery?.prNumber;
}

/** Whether the review still holds the merge: someone must approve, or asked for changes. */
export function reviewHolds(review: Pick<PullReview, "state"> | null | undefined): boolean {
  return review?.state === "required" || review?.state === "changes-requested";
}

/** A reviewer's handle as people write it where the project lives: `@alice`, `@acme/web-owners`. */
export function reviewerHandle(reviewer: PullReviewer): string {
  return reviewer.name.startsWith("@") ? reviewer.name : `@${reviewer.name}`;
}

/** Handles joined in the order the host gave them, each once: `@alice, @acme/web-owners`. */
export function reviewerHandles(reviewers: readonly PullReviewer[] | undefined): string {
  return [...new Set((reviewers ?? []).map(reviewerHandle))].join(", ");
}

/**
 * Who the review waits on, as one line's fill: the reviewers who asked for
 * changes, or else those asked and not yet answered; empty when the host
 * names no one.
 */
export function reviewWho(review: PullReview): string {
  return reviewerHandles(
    review.state === "changes-requested" && review.changesBy?.length
      ? review.changesBy
      : review.waitsOn,
  );
}

/** The handles of the reviewers the review waits on who were asked as code owners, each once. */
export function codeOwnerHandles(review: PullReview): string {
  return reviewerHandles((review.waitsOn ?? []).filter((reviewer) => reviewer.codeOwner));
}
