import type { PullApprovals, PullReview, PullReviewer } from "@shared/pullReview";
import { ForgeError, isSignInForgeFailure } from "../../forge";

/**
 * GitHub's review state of one pull request, which its REST reading does not
 * carry: `reviewDecision` says whether the branch's rules still wait on an
 * approval (null when no rule asks for one), the open review requests name
 * who was asked - a code owner marked as one - and the newest opinionated
 * review of each person says who asked for changes. `viewerCanMergeAsAdmin`
 * says the signed-in account may merge past the branch's rules, the review
 * among them. `counted` holds only reviews of people who can write to the
 * repository, the ones GitHub counts: anyone may approve a public one.
 */
export const REVIEW_QUERY =
  "query Review($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewDecision viewerCanMergeAsAdmin reviewRequests(first: 50) { nodes { asCodeOwner requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } } } } latestOpinionatedReviews(first: 50) { nodes { state author { login } } } counted: latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state author { login } } } } } }";

type ReviewNodes = {
  nodes?: ({ state?: string; author?: { login?: string } | null } | null)[];
} | null;

type ReviewAnswer = {
  errors?: unknown[];
  data?: {
    repository?: {
      pullRequest?: {
        reviewDecision?: string | null;
        viewerCanMergeAsAdmin?: boolean;
        reviewRequests?: {
          nodes?: ({
            asCodeOwner?: boolean;
            requestedReviewer?: {
              __typename?: string;
              login?: string;
              slug?: string;
              organization?: { login?: string } | null;
            } | null;
          } | null)[];
        } | null;
        latestOpinionatedReviews?: ReviewNodes;
        counted?: ReviewNodes;
      } | null;
    } | null;
  };
} | null;

/**
 * The answer to `REVIEW_QUERY` as the seam's review fact. An answer that
 * names no decision field, or carries errors, is one GitHub did not give:
 * it throws, so the caller reads it as unknown.
 */
export function reviewOfAnswer(answer: unknown, place: string, number: number): PullReview {
  const pull = (answer as ReviewAnswer)?.data?.repository?.pullRequest;
  if ((answer as ReviewAnswer)?.errors?.length || !pull || !("reviewDecision" in pull))
    throw new ForgeError("transient", `${place} did not say whether #${number} needs a review`);
  const waitsOn: PullReviewer[] = [];
  for (const node of pull.reviewRequests?.nodes ?? []) {
    const who = node?.requestedReviewer;
    const name =
      who?.__typename === "Team"
        ? who.organization?.login && who.slug
          ? `${who.organization.login}/${who.slug}`
          : undefined
        : who?.login;
    if (!name) continue;
    waitsOn.push({
      name,
      ...(who?.__typename === "Team" ? { team: true as const } : {}),
      ...(node?.asCodeOwner === true ? { codeOwner: true as const } : {}),
    });
  }
  const changesBy: PullReviewer[] = (pull.latestOpinionatedReviews?.nodes ?? []).flatMap((node) =>
    node?.state === "CHANGES_REQUESTED" && node.author?.login ? [{ name: node.author.login }] : [],
  );
  const state =
    pull.reviewDecision === "CHANGES_REQUESTED"
      ? "changes-requested"
      : pull.reviewDecision === "REVIEW_REQUIRED"
        ? "required"
        : pull.reviewDecision === "APPROVED"
          ? "approved"
          : pull.reviewDecision === null
            ? "none"
            : "unknown";
  return {
    state,
    ...(waitsOn.length ? { waitsOn } : {}),
    ...(changesBy.length ? { changesBy } : {}),
    ...(pull.viewerCanMergeAsAdmin === true ? { signInMaySkip: true as const } : {}),
  };
}

/** Who approved, who asked for changes and who was asked, in the same answer; undefined when GitHub did not list them. */
export function approvalsOfAnswer(
  answer: unknown,
  asked: PullReviewer[] | undefined,
): PullApprovals | undefined {
  const nodes = (answer as ReviewAnswer)?.data?.repository?.pullRequest?.counted?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  const from = (state: string): PullReviewer[] =>
    nodes.flatMap((node) =>
      // GitHub keeps the review of an account since deleted, and names its author as ghost.
      node?.state === state ? [{ name: node.author?.login ?? "ghost" }] : [],
    );
  return {
    by: from("APPROVED"),
    changesBy: from("CHANGES_REQUESTED"),
    ...(asked ? { asked } : {}),
  };
}

export type ReviewReading = { review: PullReview; approvals?: PullApprovals };

/**
 * The review fact and approvals one asking of `REVIEW_QUERY` gives; an asking
 * that fails, but for a refused sign-in, is unknown, never none.
 */
export async function readReview(
  ask: () => Promise<unknown>,
  place: string,
  number: number,
): Promise<ReviewReading> {
  try {
    const answer = await ask();
    const review = reviewOfAnswer(answer, place, number);
    const approvals = approvalsOfAnswer(answer, review.waitsOn);
    return { review, ...(approvals ? { approvals } : {}) };
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
    return { review: { state: "unknown" } };
  }
}
