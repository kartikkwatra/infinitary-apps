import { type ForgeChange, ForgeError, type ForgeReadiness, ForgeWriteError } from "../../forge";

export type PullJson = {
  node_id?: string;
  draft?: boolean;
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  head: { sha: string; ref: string; repo?: { full_name?: string; id?: number } | null };
  base?: { ref: string };
};

/** The fields of one pull request read by its number that say whether it may merge. */
export type PullStateJson = PullJson & {
  updated_at?: string;
  state: string;
  merged?: boolean;
  merge_commit_sha?: string | null;
  draft?: boolean;
  base: { ref: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  maintainer_can_modify?: boolean;
  user?: { login?: string; id?: number } | null;
};

export function changeOf(pull: PullJson, branch: string): ForgeChange {
  return {
    number: pull.number,
    url: pull.html_url,
    branch,
    headSha: pull.head.sha,
    ...(pull.draft ? { draft: true } : {}),
    title: pull.title,
    body: pull.body ?? "",
    ...(pull.base?.ref ? { base: pull.base.ref } : {}),
  };
}

/**
 * GitHub's `mergeable_state` in the seam's terms. `clean`, `unstable` (a
 * check failed that GitHub does not hold this sign-in to: one no rule
 * requires, or a required one under a rule set the sign-in is exempt from -
 * the app's own all-checks rule decides either) and `has_hooks` may merge
 * only once GitHub has computed `mergeable`; a state the app does not know
 * reads `computing`.
 */
export function readinessOf(pull: PullStateJson): ForgeReadiness {
  if (pull.draft === true || pull.mergeable_state === "draft") return "draft";
  switch (pull.mergeable_state) {
    case "dirty":
      return "conflict";
    case "behind":
      return "behind";
    case "blocked":
      return "blocked";
    case "clean":
    case "unstable":
    case "has_hooks":
      return pull.mergeable === true
        ? "clean"
        : pull.mergeable === false
          ? "conflict"
          : "computing";
    default:
      return pull.mergeable === false ? "conflict" : "computing";
  }
}

export function numbered(change: ForgeChange): number {
  if (change.number === undefined) {
    throw new ForgeError("unsupported", `${change.branch} has no pull request number on GitHub`);
  }
  return change.number;
}

/** A pull request as people name it, or its branch while it has no number. */
export function labelOf(change: ForgeChange): string {
  return change.number !== undefined ? `#${change.number}` : change.branch;
}

/** A refused or unanswered write to a pull request, saying whether anything could have been written. */
export function changeWriteError(status: number, operation: string, body: string): ForgeWriteError {
  const refused = [400, 401, 403, 404, 409, 413, 415, 422, 429].includes(status);
  const messages: string[] = [];
  try {
    const answer: unknown = JSON.parse(body);
    if (answer && typeof answer === "object") {
      if ("message" in answer && typeof answer.message === "string") messages.push(answer.message);
      if ("errors" in answer && Array.isArray(answer.errors)) {
        for (const error of answer.errors) {
          if (error && typeof error.message === "string") messages.push(error.message);
        }
      }
    }
  } catch {
    // An unreadable answer does not change whether the write could have happened.
  }
  return new ForgeWriteError(
    refused ? "failed" : "uncertain",
    status === 401 ? "sign-in" : status === 403 ? "permission" : "refused",
    `GitHub answered ${status} when ${operation}${refused ? ". Nothing was written." : "; read it back before any retry."}${messages.length ? ` ${messages.join(" ")}` : ""}`,
  );
}
