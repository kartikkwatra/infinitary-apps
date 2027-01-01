import type { PullApprovals, PullReview, PullReviewer } from "@shared/pullReview";
import { isSignInForgeFailure } from "../../forge";

type UserJson = { username?: string } | null | undefined;

/** One of a merge request's reviewers as `GET .../reviewers` lists them, with where their review stands. */
type ReviewerJson = { user?: UserJson; state?: string } | null;

/** A merge request's approvals as `GET .../approvals` answers. */
type ApprovalsJson = {
  approved_by?: ({ user?: UserJson } | null)[];
  approvals_left?: number;
} | null;

function named(user: UserJson): PullReviewer[] {
  return user?.username ? [{ name: user.username }] : [];
}

/**
 * A merge request's review fact from GitLab's own merge status
 * (`detailed_merge_status`): `requested_changes` is a reviewer asking for
 * changes, named by the reviewers list; `not_approved` waits on an approval,
 * from the reviewers not yet among those who approved. Any other status is
 * unknown, never none: GitLab reports one hold at a time, so a hold such as
 * `ci_must_pass` can stand in front of a `not_approved` it does not show.
 * `read` reads a path of the merge request; a list it cannot read names no
 * one, and the state still stands.
 */
export async function gitlabReview(
  status: string | undefined,
  reviewers: readonly { username?: string }[] | undefined,
  read: (part: "reviewers" | "approvals") => Promise<unknown>,
): Promise<PullReview> {
  if (status === "requested_changes") {
    const listed = await listOf<ReviewerJson>(read, "reviewers");
    const changesBy = listed.flatMap((item) =>
      item?.state === "requested_changes" ? named(item.user) : [],
    );
    return { state: "changes-requested", ...(changesBy.length ? { changesBy } : {}) };
  }
  if (status !== "not_approved") return { state: "unknown" };
  let approved: Set<string> | undefined;
  try {
    const answer = (await read("approvals")) as ApprovalsJson;
    approved = new Set(
      (answer?.approved_by ?? []).flatMap((item) => named(item?.user)).map((user) => user.name),
    );
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
  }
  // Without the approvals, who still owes one is not known: name no one.
  const waitsOn = approved
    ? (reviewers ?? []).flatMap((user) =>
        named(user).filter((reviewer) => !approved.has(reviewer.name)),
      )
    : [];
  return { state: "required", ...(waitsOn.length ? { waitsOn } : {}) };
}

/**
 * The approvals and changes requests given on a merge request, read from its
 * own lists: `approved_by` names who approved, where the answer's `approved`
 * reads true on a merge request that needs none. `left` is how many GitLab's
 * rules still ask for, which its merge status hides while another hold
 * stands in front. Undefined when a list was not given.
 */
export async function gitlabApprovals(
  read: (part: "reviewers" | "approvals") => Promise<unknown>,
): Promise<{ approvals: PullApprovals; left: number } | undefined> {
  try {
    const answer = (await read("approvals")) as ApprovalsJson;
    const reviewers = (await read("reviewers")) as ReviewerJson[];
    if (!Array.isArray(answer?.approved_by) || !Array.isArray(reviewers)) return undefined;
    const by = answer.approved_by.flatMap((item) => named(item?.user));
    return {
      approvals: {
        by,
        asked: reviewers
          .flatMap((item) => named(item?.user))
          .filter((reviewer) => !by.some((given) => given.name === reviewer.name)),
        changesBy: reviewers.flatMap((item) =>
          item?.state === "requested_changes" ? named(item.user) : [],
        ),
      },
      left: answer.approvals_left ?? 0,
    };
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
    return undefined;
  }
}

async function listOf<T>(
  read: (part: "reviewers" | "approvals") => Promise<unknown>,
  part: "reviewers",
): Promise<T[]> {
  try {
    const answer = await read(part);
    return Array.isArray(answer) ? (answer as T[]) : [];
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
    return [];
  }
}

/** One approval rule as GitLab lists a project's or a merge request's. */
type ApprovalRuleJson = {
  rule_type?: string;
  approvals_required?: number;
  eligible_approvers?: ({ username?: string } | null)[];
  applies_to_all_protected_branches?: boolean;
  protected_branches?: ({ name?: string } | null)[];
} | null;

/**
 * Who a draft merge request's rules let approve it once it is ready
 * (docs/forge.md, "A project whose merges need a review"): the eligible
 * approvers of each of its approval rules that asks for an approval, a code
 * owner rule's marked as code owners, each once, leaving out its author.
 * GitLab requests a review from none of them when it is marked ready. No
 * such rule names no one; a list GitLab does not give is unknown.
 */
export async function gitlabDraftAsks(
  read: () => Promise<unknown>,
  author: string | undefined,
): Promise<PullReviewer[] | undefined> {
  let rules: unknown;
  try {
    rules = await read();
  } catch (caught) {
    if (isSignInForgeFailure(caught)) throw caught;
    return undefined;
  }
  if (!Array.isArray(rules)) return undefined;
  const asks = new Map<string, PullReviewer>();
  for (const rule of rules as ApprovalRuleJson[]) {
    if (!rule || (rule.approvals_required ?? 0) <= 0) continue;
    for (const user of rule.eligible_approvers ?? []) {
      const name = user?.username;
      if (!name || name === author || asks.has(name)) continue;
      asks.set(name, { name, ...(rule.rule_type === "code_owner" ? { codeOwner: true } : {}) });
    }
  }
  return [...asks.values()];
}

/**
 * Whether a project's approval rules ask for an approval on `branch`: a rule
 * with approvals required that holds every branch, every protected branch,
 * or this one by name.
 */
export function gitlabRulesRequire(rules: unknown, branch: string): boolean {
  if (!Array.isArray(rules)) return false;
  return (rules as ApprovalRuleJson[]).some(
    (rule) =>
      !!rule &&
      (rule.approvals_required ?? 0) > 0 &&
      (rule.applies_to_all_protected_branches === true ||
        !rule.protected_branches?.length ||
        rule.protected_branches.some((item) => item?.name === branch)),
  );
}
