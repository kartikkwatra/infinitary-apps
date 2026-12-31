/**
 * GitLab, Bitbucket Cloud and GitHub as one repository with one request, each
 * read by its REAL provider over an in-process fetch and answering in its own
 * documented shape. `approvedBy`, `changesBy` and `draft` are what people did
 * there; `writes` is everything the app changed there, in order.
 */
import type { Forge } from "@core/forge";
import { BitbucketForge } from "@core/forge/providers/bitbucket/bitbucketForge";
import { GitHubForge } from "@core/forge/providers/github/githubForge";
import { GitLabForge } from "@core/forge/providers/gitlab/gitlabForge";

const HEAD = "4f1c2a9be07d3c55a1e8b2f06d9c4a7e3b5d1f20";
const MERGED = "c0ffee00d15ea5e0b16b00b5ca5cade0ddba11ed";
const MAIN = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

/** What the scripted host keeps, whichever host it is. */
export type ReviewHost = {
  open: boolean;
  draft: boolean;
  merged: boolean;
  title: string;
  body: string;
  branch: string;
  /** Who approved it there, and who asked for changes, by handle. */
  approvedBy: string[];
  changesBy: string[];
  /** A person marks it ready there, which the app did not ask for. */
  markReady(): void;
  /** The host answers everything but who reviewed it. */
  reviewsUnread: boolean;
  /** Everything the app asked to change on the host, in order. */
  writes: string[];
};
const newHost = (): ReviewHost => ({
  open: false,
  draft: false,
  merged: false,
  title: "",
  body: "",
  branch: "",
  approvedBy: [],
  changesBy: [],
  markReady() {
    this.draft = false;
    this.title = this.title.replace(/^Draft: /, "");
  },
  reviewsUnread: false,
  writes: [],
});
export type ScriptedHost = { host: ReviewHost; forge: Forge; origin: string };
type Answer = { status?: number; json?: unknown } | undefined;
/** What the three hosts' writes carry, each its own fields. */
type Sent = {
  query?: string;
  title?: string;
  description?: string;
  body?: string;
  draft?: boolean;
  head?: string;
  source_branch?: string;
  state_event?: string;
  source?: { branch: { name: string } };
};
type Route = (method: string, path: string, query: URLSearchParams, sent: Sent) => Answer;
const fetchOf = (strip: RegExp, route: Route): typeof fetch =>
  (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.replace(strip, ""));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const answer = route(method, path, url.searchParams, body);
    const { status = 200, json } = answer ?? { status: 404, json: { message: "404 Not Found" } };
    return new Response(json === undefined ? null : JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

export type GitLabRules = {
  /** `GET /projects/:id/approval_rules`: a list, or the status a plan without them answers. */
  project: unknown[] | number;
  /** `GET /projects/:id/merge_requests/:iid/approval_rules`. */
  request: unknown[] | number;
  /** Approvals GitLab holds the merge for. */
  required: number;
  /** The status the first read after it is marked ready answers, before GitLab recomputes it. */
  settling?: string;
};
export function gitlabReviewHost(rules: GitLabRules): ScriptedHost {
  const host = newHost();
  let settling = rules.settling;
  const status = () => {
    if (host.merged) return "not_open";
    if (host.draft) return "draft_status";
    if (settling) {
      const now = settling;
      settling = undefined;
      return now;
    }
    return host.approvedBy.length < rules.required ? "not_approved" : "mergeable";
  };
  const request = () => ({
    iid: 7,
    project_id: 41,
    source_project_id: 41,
    target_project_id: 41,
    title: host.title,
    description: host.body,
    state: host.merged ? "merged" : "opened",
    draft: host.draft,
    work_in_progress: host.draft,
    source_branch: host.branch,
    target_branch: "main",
    sha: HEAD,
    web_url: "https://gitlab.com/group/sub/r/-/merge_requests/7",
    detailed_merge_status: status(),
    merge_status: "can_be_merged",
    has_conflicts: false,
    author: { id: 5, username: "sam" },
    reviewers: [],
    squash_commit_sha: host.merged ? MERGED : null,
    merge_commit_sha: null,
    squash: true,
  });
  const P = "/projects/group/sub/r";
  const forge = new GitLabForge(
    { kind: "gitlab", host: "gitlab.com", owner: "group/sub", name: "r", dir: "" },
    {
      token: async () => "glpat-disposable",
      apiBaseUrl: "https://gitlab.com/api/v4",
      fetch: fetchOf(/^\/api\/v4/, (method, path, query, body) => {
        const at = `${method} ${path}`;
        if (at === `GET ${P}`)
          return {
            json: {
              id: 41,
              default_branch: "main",
              path_with_namespace: "group/sub/r",
              squash_option: "default_on",
              merge_method: "merge",
              visibility: "private",
            },
          };
        if (at === `GET ${P}/approval_rules`)
          return typeof rules.project === "number"
            ? {
                status: rules.project,
                json: { message: rules.project === 403 ? "403 Forbidden" : "404 Not Found" },
              }
            : { json: rules.project };
        if (at === `GET ${P}/merge_requests/7/approval_rules`)
          return typeof rules.request === "number"
            ? { status: rules.request, json: { message: "404 Not Found" } }
            : { json: rules.request };
        if (at === `GET ${P}/merge_requests/7/approvals` && host.reviewsUnread)
          return { status: 500, json: { message: "500 Internal Server Error" } };
        if (at === `GET ${P}/merge_requests/7/approvals`)
          return {
            json: {
              approvals_required: rules.required,
              approvals_left: Math.max(0, rules.required - host.approvedBy.length),
              approved_by: host.approvedBy.map((username, at) => ({
                user: { id: 20 + at, username },
              })),
            },
          };
        if (at === `GET ${P}/merge_requests/7/reviewers`)
          return {
            json: host.changesBy.map((username, at) => ({
              user: { id: 30 + at, username },
              state: "requested_changes",
            })),
          };
        if (at === `GET ${P}/merge_requests`)
          return {
            json:
              host.open && !host.merged && query.get("source_branch") === host.branch
                ? [request()]
                : [],
          };
        if (at === `POST ${P}/merge_requests`) {
          Object.assign(host, {
            open: true,
            branch: body.source_branch,
            body: body.description,
            title: body.title,
            draft: /^Draft: /.test(body.title ?? ""),
          });
          host.writes.push(`opened${host.draft ? " as a draft" : " ready for review"}`);
          return { status: 201, json: request() };
        }
        if (at === `GET ${P}/merge_requests/7`) return { json: request() };
        if (at === `PUT ${P}/merge_requests/7`) {
          if (body.title !== undefined) {
            const was = host.draft;
            host.title = body.title;
            host.draft = /^Draft: /.test(body.title);
            if (was && !host.draft) host.writes.push("marked ready");
          }
          if (body.description !== undefined) host.body = body.description;
          if (body.state_event) host.writes.push(body.state_event);
          return { json: request() };
        }
        if (at === `PUT ${P}/merge_requests/7/merge`) {
          // GitLab recomputes the status itself on this call, then answers 405 for one its rules hold.
          settling = undefined;
          if (host.draft || host.approvedBy.length < rules.required) {
            host.writes.push(`merge asked, refused 405 (${status()})`);
            return { status: 405, json: { message: "405 Method Not Allowed" } };
          }
          host.merged = true;
          host.writes.push("MERGED");
          return { json: request() };
        }
        if (at === `GET ${P}/merge_requests/7/pipelines` || at === `GET ${P}/pipelines`)
          return {
            json: [
              {
                id: 900,
                sha: HEAD,
                ref: host.branch,
                status: "success",
                source: "push",
                project_id: 41,
                web_url: "https://gitlab.com/p/900",
              },
            ],
          };
        if (path === "/projects/41/pipelines/900/jobs")
          return {
            json: [{ id: 1, name: "unit", status: "success", web_url: "https://gitlab.com/j/1" }],
          };
        if (method === "GET" && path.startsWith(`${P}/repository/branches/`))
          return { json: { name: "b", commit: { id: path.endsWith("/main") ? MAIN : HEAD } } };
        if (at === "GET /user") return { json: { id: 5, username: "sam" } };
        if (at === `GET ${P}/merge_requests/7/notes`) return { json: [] };
        return undefined;
      }),
    } as never,
  );
  return { host, forge: forge as unknown as Forge, origin: "https://gitlab.com/group/sub/r.git" };
}

export type BitbucketRules = {
  reviewers?: string[];
  defaults?: string[];
  /** Approvals the branch restriction asks for, and whether it stops the merge (Premium) or only warns. */
  minimum?: { approvals: number; blocking: boolean };
};
export function bitbucketReviewHost(rules: BitbucketRules): ScriptedHost {
  const host = newHost();
  const R = "/repositories/field-team/field-notes";
  const person = (nickname: string) => ({
    user: { nickname },
    role: rules.reviewers?.includes(nickname) ? "REVIEWER" : "PARTICIPANT",
    approved: host.approvedBy.includes(nickname),
    state: host.approvedBy.includes(nickname)
      ? "approved"
      : host.changesBy.includes(nickname)
        ? "changes_requested"
        : null,
  });
  const request = () => ({
    type: "pullrequest",
    id: 7,
    title: host.title,
    description: host.body,
    state: host.merged ? "MERGED" : "OPEN",
    draft: host.draft,
    author: { uuid: "{sam}", nickname: "sam" },
    ...(host.reviewsUnread
      ? {}
      : {
          participants: [
            ...new Set([...(rules.reviewers ?? []), ...host.approvedBy, ...host.changesBy]),
          ].map(person),
        }),
    source: {
      branch: { name: host.branch },
      commit: { hash: HEAD.slice(0, 12) },
      repository: { full_name: "field-team/field-notes" },
    },
    destination: { branch: { name: "main" }, commit: { hash: MAIN.slice(0, 12) } },
    merge_commit: host.merged ? { hash: MERGED.slice(0, 12) } : null,
    links: { html: { href: "https://bitbucket.org/field-team/field-notes/pull-requests/7" } },
  });
  const short = () => (rules.minimum ? host.approvedBy.length < rules.minimum.approvals : false);
  const forge = new BitbucketForge(
    { kind: "bitbucket", host: "bitbucket.org", owner: "field-team", name: "field-notes", dir: "" },
    {
      token: async () => "disposable",
      apiBaseUrl: "https://api.bitbucket.org/2.0",
      fetch: fetchOf(/^\/2\.0/, (method, path, _query, body) => {
        const at = `${method} ${path}`;
        if (at === `GET ${R}`)
          return {
            json: {
              full_name: "field-team/field-notes",
              mainbranch: { name: "main" },
              is_private: true,
              uuid: "{r}",
            },
          };
        if (at === `GET ${R}/pullrequests`)
          return { json: { values: host.open && !host.merged ? [request()] : [] } };
        if (at === `POST ${R}/pullrequests`) {
          Object.assign(host, {
            open: true,
            branch: body.source?.branch.name,
            title: body.title,
            body: body.description,
            draft: body.draft === true,
          });
          host.writes.push(`opened${host.draft ? " as a draft" : " ready for review"}`);
          return { status: 201, json: request() };
        }
        if (at === `GET ${R}/pullrequests/7`) return { json: request() };
        if (at === `PUT ${R}/pullrequests/7`) {
          if (body.draft === false && host.draft) {
            host.draft = false;
            host.writes.push("marked ready");
          }
          return { json: request() };
        }
        if (at === `GET ${R}/pullrequests/7/mergeability/checks`)
          return {
            json: {
              values: [
                { type: "git_mergeability_check", status: "PASSED", blocking: false },
                ...(rules.minimum
                  ? [
                      {
                        type: "standard_merge_check",
                        status: short() ? "FAILED" : "PASSED",
                        blocking: short() && rules.minimum.blocking,
                        check: { kind: "minimum_approvals", value: rules.minimum.approvals },
                      },
                    ]
                  : []),
              ],
            },
          };
        if (at === `POST ${R}/pullrequests/7/merge`) {
          if (host.draft || (short() && rules.minimum?.blocking)) {
            host.writes.push("merge asked, refused 400");
            return {
              status: 400,
              json: { type: "error", error: { message: "Unresolved merge checks" } },
            };
          }
          host.merged = true;
          host.writes.push("MERGED");
          return { json: request() };
        }
        if (at === `GET ${R}/effective-default-reviewers`)
          return {
            json: { values: (rules.defaults ?? []).map((nickname) => ({ user: { nickname } })) },
          };
        if (path.startsWith(`${R}/commit/`) && path.endsWith("/statuses"))
          return {
            json: {
              values: [
                {
                  key: "unit",
                  name: "Unit tests",
                  state: "SUCCESSFUL",
                  url: "https://ci.example/1",
                },
              ],
            },
          };
        if (method === "GET" && path.startsWith(`${R}/commit/`)) {
          const asked = path.slice(`${R}/commit/`.length);
          return { json: { hash: [HEAD, MERGED, MAIN].find((sha) => sha.startsWith(asked)) } };
        }
        if (method === "GET" && path.startsWith(`${R}/refs/branches/`))
          return {
            json: {
              target: { hash: path.endsWith("/main") ? MAIN : HEAD },
              merge_strategies: ["squash", "merge_commit", "rebase_merge"],
            },
          };
        return undefined;
      }),
    } as never,
  );
  return {
    host,
    forge: forge as unknown as Forge,
    origin: "https://bitbucket.org/field-team/field-notes.git",
  };
}

export type GitHubRules = {
  required: number;
  codeOwners?: string;
  admin?: boolean;
};
export function githubReviewHost(rules: GitHubRules): ScriptedHost {
  const host = newHost();
  const R = "/repos/o/r";
  const held = () => host.approvedBy.length < rules.required;
  const request = () => ({
    number: 7,
    node_id: "PR_1",
    html_url: "https://github.com/o/r/pull/7",
    state: host.merged ? "closed" : "open",
    merged: host.merged,
    merge_commit_sha: host.merged ? MERGED : null,
    draft: host.draft,
    title: host.title,
    body: host.body,
    head: { sha: HEAD, ref: host.branch, repo: { id: 1, full_name: "o/r" } },
    base: { ref: "main", sha: MAIN, repo: { id: 1, full_name: "o/r" } },
    user: { id: 5, login: "sam" },
    mergeable: true,
    mergeable_state: host.draft ? "draft" : held() ? "blocked" : "clean",
    updated_at: "2026-12-30T12:00:00Z",
  });
  const forge = new GitHubForge(
    { kind: "github", host: "github.com", dir: "/r", owner: "o", name: "r" },
    {
      token: async () => "gho_disposable",
      apiBaseUrl: "https://api.github.com",
      sleep: async () => {},
      fetch: fetchOf(/^/, (method, path, _query, body) => {
        const at = `${method} ${path}`;
        if (at === "POST /graphql") {
          const query = String(body.query);
          if (query.includes("markPullRequestReadyForReview")) {
            host.draft = false;
            host.writes.push("marked ready");
            return {
              json: {
                data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
              },
            };
          }
          if (query.includes("reviewDecision") && host.reviewsUnread)
            return { status: 502, json: { message: "Server Error" } };
          if (query.includes("reviewDecision"))
            return {
              json: {
                data: {
                  repository: {
                    pullRequest: {
                      reviewDecision: rules.required
                        ? held()
                          ? "REVIEW_REQUIRED"
                          : "APPROVED"
                        : null,
                      viewerCanMergeAsAdmin: rules.admin === true,
                      reviewRequests: { nodes: [] },
                      latestOpinionatedReviews: { nodes: [] },
                      counted: {
                        nodes: [
                          ...host.approvedBy.map((login) => ({
                            state: "APPROVED",
                            author: { login },
                          })),
                          ...host.changesBy.map((login) => ({
                            state: "CHANGES_REQUESTED",
                            author: { login },
                          })),
                        ],
                      },
                    },
                  },
                },
              },
            };
          if (query.includes("isInMergeQueue"))
            return { json: { data: { repository: { pullRequest: { isInMergeQueue: false } } } } };
          return undefined;
        }
        if (at === `GET ${R}`)
          return {
            json: {
              id: 1,
              full_name: "o/r",
              default_branch: "main",
              allow_squash_merge: true,
              allow_merge_commit: true,
              allow_rebase_merge: true,
              permissions: { push: true, admin: rules.admin === true },
              private: true,
            },
          };
        if (at === `GET ${R}/rules/branches/main`)
          return {
            json: rules.required
              ? [
                  {
                    type: "pull_request",
                    ruleset_id: 3,
                    parameters: { required_approving_review_count: rules.required },
                  },
                ]
              : [],
          };
        if (at === `GET ${R}/rulesets/3`)
          return {
            json: {
              id: 3,
              name: "main",
              current_user_can_bypass: rules.admin ? "always" : "never",
            },
          };
        if (at === `GET ${R}/pulls`) return { json: host.open && !host.merged ? [request()] : [] };
        if (at === `POST ${R}/pulls`) {
          Object.assign(host, {
            open: true,
            branch: body.head,
            title: body.title,
            body: body.body,
            draft: body.draft === true,
          });
          host.writes.push(`opened${host.draft ? " as a draft" : " ready for review"}`);
          return { status: 201, json: request() };
        }
        if (at === `GET ${R}/pulls/7`) return { json: request() };
        if (at === `GET ${R}/pulls/7/files`) return { json: [{ filename: "src/meter.ts" }] };
        if (path.startsWith(`${R}/contents/`))
          return rules.codeOwners && path.endsWith(".github/CODEOWNERS")
            ? {
                json: {
                  encoding: "base64",
                  content: Buffer.from(rules.codeOwners).toString("base64"),
                },
              }
            : { status: 404, json: { message: "Not Found" } };
        if (at === `PUT ${R}/pulls/7/merge-async` || at === `PUT ${R}/pulls/7/merge`) {
          if (host.draft || (held() && !rules.admin)) {
            host.writes.push("merge asked, refused 405");
            return {
              status: 405,
              json: {
                message: "At least 1 approving review is required by reviewers with write access.",
              },
            };
          }
          host.merged = true;
          host.writes.push("MERGED");
          return at.endsWith("async")
            ? { json: { status: "merged", details: { sha: MERGED } } }
            : { json: { merged: true, sha: MERGED } };
        }
        if (at === `GET ${R}/commits/${HEAD}/check-runs`)
          return {
            json: {
              total_count: 1,
              check_runs: [
                {
                  id: 11,
                  name: "unit",
                  status: "completed",
                  conclusion: "success",
                  started_at: "2026-12-30T11:00:00Z",
                  completed_at: "2026-12-30T11:10:00Z",
                  app: { slug: "ci" },
                  check_suite: { id: 911 },
                },
              ],
            },
          };
        if (at === `GET ${R}/commits/${HEAD}/status`)
          return { json: { state: "success", total_count: 0, statuses: [] } };
        if (at === `GET ${R}/commits/${HEAD}/statuses`) return { json: [] };
        if (at === `GET ${R}/commits/${HEAD}/check-suites`)
          return { json: { total_count: 0, check_suites: [] } };
        if (at === `GET ${R}/actions/runs`) return { json: { total_count: 0, workflow_runs: [] } };
        if (at === `GET ${R}/actions/workflows`) return { json: { total_count: 0, workflows: [] } };
        if (method === "GET" && path.startsWith(`${R}/git/ref/heads/`))
          return {
            json: { object: { type: "commit", sha: path.endsWith("/main") ? MAIN : HEAD } },
          };
        if (at === "GET /user") return { json: { id: 5, login: "sam" } };
        if (at === `GET ${R}/branches/main`)
          return { json: { name: "main", protected: false, commit: { sha: MAIN } } };
        return undefined;
      }),
    } as never,
  );
  return { host, forge: forge as unknown as Forge, origin: "https://github.com/o/r.git" };
}
