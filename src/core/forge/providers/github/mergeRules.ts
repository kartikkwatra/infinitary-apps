import type { MergeWays } from "@shared/batches";
import { ForgeError, type ForgeRuleset } from "../../forge";
import { waysUnderRules } from "../../mergeWays";

/** The most pages of a branch's rules a reading follows (100 a page). */
const MAX_RULE_PAGES = 5;

/**
 * What a project's own settings and its branches' rule sets say of a merge:
 * the ways it allows, what this sign-in may skip and whether a review comes
 * first. What the rules ask of a pull request's checks is `./branchRules.ts`.
 */
export class GitHubMergeRules {
  constructor(
    private readonly calls: {
      place: string;
      repoPath: () => string;
      read: (path: string) => Promise<unknown>;
    },
  ) {}

  /**
   * The active rule sets holding `branch` (`GET /rules/branches/{branch}`),
   * each read once for what this sign-in may skip (`current_user_can_bypass`).
   * A list longer than the app reads is refused, never read as complete.
   */
  async branchRules(branch: string): Promise<ForgeRuleset[]> {
    const found = new Map<number, { rules: Set<string>; mergeMethods?: string[] }>();
    const path = `${this.calls.repoPath()}/rules/branches/${branch.split("/").map(encodeURIComponent).join("/")}`;
    for (let page = 1; ; page++) {
      if (page > MAX_RULE_PAGES) {
        throw new ForgeError(
          "refused",
          `${this.calls.place} holds this branch to more rules than the app reads.`,
        );
      }
      const rules = (await this.calls.read(`${path}?per_page=100&page=${page}`)) as {
        type?: string;
        ruleset_id?: number;
        parameters?: { allowed_merge_methods?: string[]; merge_method?: string };
      }[];
      for (const rule of rules) {
        const id = typeof rule.ruleset_id === "number" ? rule.ruleset_id : 0;
        const entry = found.get(id) ?? { rules: new Set<string>() };
        if (rule.type) entry.rules.add(rule.type);
        const methods = rule.parameters?.allowed_merge_methods;
        // A merge queue merges every pull request its own one way, whatever a request names.
        const queueWay = rule.parameters?.merge_method;
        const named =
          rule.type === "pull_request" && Array.isArray(methods)
            ? methods
            : rule.type === "merge_queue" && typeof queueWay === "string"
              ? [queueWay.toLowerCase()]
              : undefined;
        if (named)
          entry.mergeMethods = entry.mergeMethods
            ? entry.mergeMethods.filter((method) => named.includes(method))
            : named;
        found.set(id, entry);
      }
      if (rules.length < 100) break;
    }
    const sets: ForgeRuleset[] = [];
    for (const [id, entry] of found) {
      // A rule GitHub names no rule set for cannot be read for a skip.
      const set =
        id === 0
          ? {}
          : ((await this.calls.read(`${this.calls.repoPath()}/rulesets/${id}`)) as {
              name?: string;
              current_user_can_bypass?: string;
            });
      const bypass = set.current_user_can_bypass;
      sets.push({
        id,
        name: set.name ?? (id === 0 ? "an unnamed rule set" : `rule set ${id}`),
        bypass:
          bypass === "always" ||
          bypass === "pull_requests_only" ||
          bypass === "exempt" ||
          bypass === "never"
            ? bypass
            : null,
        rules: [...entry.rules],
        ...(entry.mergeMethods ? { mergeMethods: entry.mergeMethods } : {}),
      });
    }
    return sets;
  }

  /**
   * Whether a rule set's pull request rule on `branch` asks for an approval
   * or a code owner's review (`GET /rules/branches/{branch}`). A branch
   * protection rule is readable only by an administrator, so a project held
   * only by one is found from its first pull request instead.
   */
  async reviewRequired(branch: string): Promise<boolean> {
    const path = `${this.calls.repoPath()}/rules/branches/${branch.split("/").map(encodeURIComponent).join("/")}`;
    for (let page = 1; page <= MAX_RULE_PAGES; page++) {
      const rules = (await this.calls.read(`${path}?per_page=100&page=${page}`)) as {
        type?: string;
        parameters?: {
          required_approving_review_count?: number;
          require_code_owner_review?: boolean;
        };
      }[];
      if (
        rules.some(
          (rule) =>
            rule.type === "pull_request" &&
            ((rule.parameters?.required_approving_review_count ?? 0) > 0 ||
              rule.parameters?.require_code_owner_review === true),
        )
      )
        return true;
      if (rules.length < 100) return false;
    }
    return false;
  }

  /** The repository's own merge buttons, narrowed by its default branch's rules. */
  async mergeWays(): Promise<MergeWays> {
    const repo = (await this.calls.read(this.calls.repoPath())) as {
      default_branch?: string;
      allow_squash_merge?: boolean;
      allow_merge_commit?: boolean;
      allow_rebase_merge?: boolean;
    };
    // GitHub leaves the three out for a sign-in that cannot push: unknown, never read as allowed.
    if (
      typeof repo.allow_squash_merge !== "boolean" ||
      typeof repo.allow_merge_commit !== "boolean" ||
      typeof repo.allow_rebase_merge !== "boolean" ||
      !repo.default_branch
    )
      throw new ForgeError(
        "permission",
        `${this.calls.place} did not say which merges this project allows for this sign-in.`,
      );
    // A project with no rules, or a plan without them, answers none.
    const rules = await this.branchRules(repo.default_branch).catch((caught: unknown) => {
      if (
        caught instanceof ForgeError &&
        (caught.failure === "permission" || caught.failure === "not-found")
      )
        return [] as ForgeRuleset[];
      throw caught;
    });
    return waysUnderRules(
      {
        squash: repo.allow_squash_merge,
        merge: repo.allow_merge_commit,
        rebase: repo.allow_rebase_merge,
      },
      rules,
    );
  }
}
