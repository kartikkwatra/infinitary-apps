import type { PullApprovals, PullReview, PullReviewer } from "@shared/pullReview";
import { isSignInForgeFailure } from "../../forge";

/** One person on a Bitbucket Cloud pull request, as its own reading lists them. */
export type CloudParticipantJson = {
  user?: { nickname?: string; username?: string } | null;
  /** `REVIEWER` or `PARTICIPANT`. */
  role?: string;
  approved?: boolean;
  /** `approved`, `changes_requested`, or null for no review yet. */
  state?: string | null;
};

/**
 * Bitbucket Cloud's merge checks that hold a pull request for an approval
 * (its branch restrictions' kinds).
 */
const APPROVAL_CHECKS = new Set(["minimum_approvals", "minimum_default_reviewer_approvals"]);

function cloudName(participant: CloudParticipantJson): PullReviewer[] {
  const name = participant.user?.nickname ?? participant.user?.username;
  return name ? [{ name }] : [];
}

/**
 * A Bitbucket Cloud pull request's review fact from its participants and the
 * kinds of its blocking merge checks: a participant whose review asks for
 * changes is a changes request; a blocking approval check waits on the
 * reviewers who have not approved; any other hold is not a review.
 */
export function cloudReview(
  participants: readonly CloudParticipantJson[] | undefined,
  blockingKinds: readonly string[],
): PullReview {
  const people = participants ?? [];
  const changesBy = people.flatMap((person) =>
    person.state === "changes_requested" ? orFormer(cloudName(person)) : [],
  );
  if (changesBy.length || blockingKinds.includes("no_changes_requested"))
    return { state: "changes-requested", ...(changesBy.length ? { changesBy } : {}) };
  if (!blockingKinds.some((kind) => APPROVAL_CHECKS.has(kind))) return { state: "none" };
  const waitsOn = people.flatMap((person) =>
    person.role === "REVIEWER" && person.approved !== true ? cloudName(person) : [],
  );
  return { state: "required", ...(waitsOn.length ? { waitsOn } : {}) };
}

/** The reviewer a review counts for: Bitbucket keeps one whose account is gone, and names no handle. */
const orFormer = (named: PullReviewer[]): PullReviewer[] =>
  named.length ? named : [{ name: "former-user" }];

/** Who approved a Cloud pull request and who asked for changes, whatever its merge checks require. */
export function cloudApprovals(
  participants: readonly CloudParticipantJson[] | undefined,
): PullApprovals | undefined {
  return (
    participants && {
      by: participants.flatMap((person) =>
        person.approved === true ? orFormer(cloudName(person)) : [],
      ),
      changesBy: participants.flatMap((person) =>
        person.state === "changes_requested" ? orFormer(cloudName(person)) : [],
      ),
      asked: participants.flatMap((person) =>
        person.role === "REVIEWER" && person.approved !== true ? cloudName(person) : [],
      ),
    }
  );
}

/** One reviewer on a Bitbucket Data Center pull request. */
export type DataCenterReviewerJson = {
  user?: { name?: unknown; slug?: unknown } | null;
  /** `APPROVED`, `NEEDS_WORK` or `UNAPPROVED`. */
  status?: unknown;
  approved?: unknown;
};

function dataCenterName(reviewer: DataCenterReviewerJson): PullReviewer[] {
  const name = reviewer.user?.slug ?? reviewer.user?.name;
  return typeof name === "string" && name ? [{ name }] : [];
}

/**
 * A Data Center pull request held by merge vetoes, read from its reviewers'
 * typed statuses, never the vetoes' words: a reviewer marking it needs work
 * is a changes request; reviewers who have not approved are who it waits
 * on; with no reviewer to name, the server did not say whether the veto is
 * a review, so it is unknown.
 */
export function dataCenterReview(
  reviewers: readonly DataCenterReviewerJson[] | undefined,
): PullReview {
  const people = reviewers ?? [];
  const changesBy = people.flatMap((person) =>
    person.status === "NEEDS_WORK" ? orFormer(dataCenterName(person)) : [],
  );
  if (changesBy.length) return { state: "changes-requested", changesBy };
  const waitsOn = people.flatMap((person) =>
    person.status !== "APPROVED" && person.approved !== true ? dataCenterName(person) : [],
  );
  return waitsOn.length ? { state: "required", waitsOn } : { state: "unknown" };
}

/** Who approved a Data Center pull request and who marked it needs work. */
export function dataCenterApprovals(
  reviewers: readonly DataCenterReviewerJson[] | undefined,
): PullApprovals | undefined {
  return (
    reviewers && {
      by: reviewers.flatMap((person) =>
        person.status === "APPROVED" || person.approved === true
          ? orFormer(dataCenterName(person))
          : [],
      ),
      changesBy: reviewers.flatMap((person) =>
        person.status === "NEEDS_WORK" ? orFormer(dataCenterName(person)) : [],
      ),
      asked: reviewers.flatMap((person) =>
        person.status !== "APPROVED" && person.approved !== true ? dataCenterName(person) : [],
      ),
    }
  );
}

/**
 * Who marking a Bitbucket draft ready would reach (docs/forge.md, "A project
 * whose merges need a review"): the reviewers the draft already lists, whom
 * Bitbucket notifies once it is ready; with none listed, the repository's
 * default reviewers, read by `defaults`, which name who its rules expect to
 * approve rather than people Bitbucket will notify (`asksEligible`). Each
 * once, leaving out the author. A default-reviewer read that fails is
 * unknown, never no one.
 */
export async function bitbucketDraftAsks(
  listed: readonly PullReviewer[],
  author: string | undefined,
  defaults: () => Promise<PullReviewer[]>,
): Promise<PullReview> {
  const others = (people: readonly PullReviewer[]) => {
    const kept = new Map<string, PullReviewer>();
    for (const person of people)
      if (person.name !== author && !kept.has(person.name)) kept.set(person.name, person);
    return [...kept.values()];
  };
  const asks = others(listed);
  if (asks.length) return { state: "unknown", asks };
  try {
    return { state: "unknown", asks: others(await defaults()), asksEligible: true };
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
    return { state: "unknown" };
  }
}

/** A Bitbucket Cloud participant's handle, for a draft's listed reviewers. */
export function cloudReviewers(
  participants: readonly CloudParticipantJson[] | undefined,
): PullReviewer[] {
  return (participants ?? []).flatMap((person) =>
    person.role === "REVIEWER" ? cloudName(person) : [],
  );
}

/** A Data Center pull request's listed reviewers, for a draft. */
export function dataCenterReviewers(
  reviewers: readonly DataCenterReviewerJson[] | undefined,
): PullReviewer[] {
  return (reviewers ?? []).flatMap(dataCenterName);
}

/** A Data Center user's handle: its slug, else its name. */
export function dataCenterUser(
  user: { name?: unknown; slug?: unknown } | null | undefined,
): PullReviewer[] {
  return dataCenterName({ user });
}
