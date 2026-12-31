import { createHash } from "node:crypto";
import { conditionalGets } from "../../src/core/forge/providers/github/conditionalGets";
import { GitHubForge } from "../../src/core/forge/providers/github/githubForge";
import type { HourlyLimit } from "./hourlyLimit";

/**
 * GitHub as a round of watches meets it: one record of workflow runs,
 * answered over REST and over the batched GraphQL queries the way GitHub
 * answers both (docs/forge.md, "Batched watch reads"). The shapes are its
 * live answers of Dec 25, 2026. Every REST answer carries an `ETag`, and one
 * that has not changed is a 304, which GitHub does not count.
 */

export type WatchedJob = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started: string;
  completed: string | null;
  failedStep?: string;
  /** Steps GraphQL says a job holds, past those it answered. */
  steps?: number;
  /** A check another tool added to the run's suite, which GraphQL lists and which is no job. */
  notAJob?: true;
};

export type WatchedRunFixture = {
  id: number;
  suite: number;
  /** The run's name over REST: the workflow's, or what its `run-name` makes. */
  name: string;
  workflow: number;
  event: string;
  number: number;
  branch: string;
  head: string;
  attempt: number;
  status: string;
  conclusion: string | null;
  created: string;
  started: string;
  updated: string;
  jobs: WatchedJob[];
  /** Jobs of the attempt before a rerun, which GitHub still answers by their own number. */
  earlier?: WatchedJob[];
  /** The open pull request GitHub links the run to; none for a pushed branch's own run. */
  pull?: number;
  /** GraphQL answers null for it, as for an item it left out. */
  leftOut?: true;
  /** GraphQL says it holds this many checks, past the page it answered. */
  total?: number;
  /** The checks of all its attempts; a rerun lists every job again unless this says otherwise. */
  every?: number;
  /** GraphQL answers it as this other run's number. */
  answeredAs?: number;
};

/** What a pull request's own page says, over both of GitHub's readings of it. */
export type PullFixture = {
  updated: string;
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  title: string;
  base: string;
  mergeState: "clean" | "unstable" | "dirty" | "behind" | "blocked" | "unknown";
  /** GraphQL answers null for it, as for an item it left out. */
  leftOut: boolean;
  /** REST still answers this merge state: GitHub's servers catch up with one another in a moment. */
  restMergeState?: PullFixture["mergeState"];
  /** GraphQL says its version holds this many check suites, past the page it answered. */
  suites?: number;
  /** A check of another app, whose suite keeps its last update when the check moves (Vercel's, Dec 30, 2026). */
  otherApp?: { conclusion: string | null; ended: string | null };
  /** GraphQL says the other app's suite holds this many checks, past the page it answered. */
  otherChecks?: number;
};

const OTHER_SUITE = 141_456_437_715;
const otherAppsCheck = (check: NonNullable<PullFixture["otherApp"]>) => ({
  id: 161_793_200_647,
  name: "Vercel Agent Approval",
  status: check.conclusion ? "completed" : "in_progress",
  conclusion: check.conclusion,
  started_at: CREATED,
  completed_at: check.ended,
});

export const OWNER = "acme";
export const PROJECT = "meter";
/** Where GitHub's signed redirect leads a log's reader; its reads count toward no limit. */
const STORAGE = "productionresultssa4.blob.core.windows.net";
const FAILED_CHECKS = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"]);
/** The start of every fixture run: when run 51849533596 of the project was created. */
export const CREATED = "2026-12-25T21:00:47Z";

export function watchedRun(
  id: number,
  over: Partial<WatchedRunFixture> & Pick<WatchedRunFixture, "head" | "branch">,
): WatchedRunFixture {
  return {
    id,
    suite: id + 5_000_000,
    name: "ci",
    workflow: 424_213_301,
    event: "push",
    number: 1,
    attempt: 1,
    status: "in_progress",
    conclusion: null,
    created: CREATED,
    started: CREATED,
    updated: CREATED,
    jobs: [],
    ...over,
  };
}

type Refuse = (
  method: string,
  path: string,
  body: string,
) => Response | undefined | Promise<Response | undefined>;

/** The hours GitHub counts, and the points it charges a GraphQL query. */
export type GitHubLimits = {
  rest: HourlyLimit;
  graphql: HourlyLimit;
  points: (query: string) => number;
};

/**
 * One project's GitHub; `owner` names another's, such as the project a fork
 * came from, and `hearing` wraps its fetch as the app's own wiring does.
 */
export function watchedGitHub(
  runs: () => readonly WatchedRunFixture[],
  owner = OWNER,
  hearing: (fetcher: typeof fetch) => typeof fetch = (fetcher) => fetcher,
) {
  const REPO = `/repos/${owner}/${PROJECT}`;
  const PAGE = `https://github.com/${owner}/${PROJECT}`;
  /** Every request, and whether GitHub counts it: a 304 is free, and GraphQL has its own limit. */
  const requests: { method: string; path: string; counted: boolean; body: string }[] = [];
  /** Without `limits` no answer names a limit. */
  const control: {
    refuse: Refuse;
    statuses: Record<string, object[]>;
    limits?: GitHubLimits;
    /** A job's stored log, by its storage path. */
    log: (path: string) => string;
    /** What a pull request's page says past an open one's that nobody touched, by its number. */
    pulls: Record<number, Partial<PullFixture>>;
    /** The checks a rule set on the base branch requires. */
    required: string[];
  } = {
    pulls: {},
    required: [],
    refuse: () => undefined,
    log: (path) => `2026-12-25T21:00:50Z log of job ${path.slice(1)}`,
    statuses: {},
  };
  const repository = { id: 1, full_name: `${owner}/${PROJECT}` };
  /** The links GitHub gives a run or check: the pull request's number, branch and version. */
  const links = (run: WatchedRunFixture) =>
    run.pull
      ? [
          {
            number: run.pull,
            head: { ref: run.branch, sha: run.head, repo: { id: 1, name: PROJECT } },
            base: { ref: "main", repo: { id: 1, name: PROJECT } },
          },
        ]
      : [];
  const pullState = (number: number | undefined): PullFixture => ({
    updated: CREATED,
    state: "open",
    merged: false,
    draft: false,
    title: "Keep the round together",
    base: "main",
    mergeState: "clean",
    leftOut: false,
    ...control.pulls[number ?? 0],
  });
  const pull = (run: WatchedRunFixture) => {
    const is = pullState(run.pull);
    const mergeState = is.restMergeState ?? is.mergeState;
    return {
      number: run.pull,
      html_url: `${PAGE}/pull/${run.pull}`,
      title: is.title,
      body: null,
      state: is.state,
      merged: is.merged,
      ...(is.draft ? { draft: true } : {}),
      updated_at: is.updated,
      head: { ref: run.branch, sha: run.head, repo: repository },
      base: { ref: is.base },
      mergeable: mergeState === "unknown" ? null : mergeState !== "dirty",
      mergeable_state: mergeState,
    };
  };

  const stepsOf = (job: WatchedJob) => [
    { name: "Set up job", status: "completed", conclusion: "success", number: 1 },
    ...(job.failedStep
      ? [{ name: job.failedStep, status: "completed", conclusion: "failure", number: 2 }]
      : []),
  ];
  const restJob = (run: WatchedRunFixture, job: WatchedJob) => ({
    id: job.id,
    run_id: run.id,
    head_sha: run.head,
    run_attempt: run.attempt,
    name: job.name,
    status: job.status,
    conclusion: job.conclusion,
    runner_id: 7,
    steps: stepsOf(job).map((step) => ({
      ...step,
      started_at: job.started,
      completed_at: job.completed,
    })),
  });
  const restRun = (run: WatchedRunFixture) => ({
    id: run.id,
    name: run.name,
    check_suite_id: run.suite,
    workflow_id: run.workflow,
    event: run.event,
    run_number: run.number,
    run_attempt: run.attempt,
    status: run.status,
    conclusion: run.conclusion,
    head_sha: run.head,
    head_branch: run.branch,
    head_repository: repository,
    pull_requests: links(run),
    html_url: `${PAGE}/actions/runs/${run.id}`,
    created_at: run.created,
    run_started_at: run.started,
    updated_at: run.updated,
  });

  function rest(path: string): unknown {
    const url = new URL(path, "https://api.github.com");
    const at = url.pathname.slice(REPO.length);
    if (at === "") return { ...repository, default_branch: "main" };
    const one = /^\/actions\/runs\/(\d+)(\/jobs)?$/.exec(at);
    if (one) {
      const run = runs().find((item) => item.id === Number(one[1]));
      if (!run) return undefined;
      return one[2]
        ? {
            total_count: run.jobs.filter((job) => !job.notAJob).length,
            jobs: run.jobs.filter((job) => !job.notAJob).map((job) => restJob(run, job)),
          }
        : restRun(run);
    }
    const single = /^\/actions\/jobs\/(\d+)$/.exec(at);
    if (single) {
      for (const run of runs())
        for (const job of run.jobs)
          if (job.id === Number(single[1]) && !job.notAJob) return restJob(run, job);
      for (const run of runs())
        for (const job of run.earlier ?? [])
          if (job.id === Number(single[1]))
            return restJob({ ...run, attempt: run.attempt - 1 }, job);
      return undefined;
    }
    if (at === "/actions/runs") {
      const head = url.searchParams.get("head_sha");
      const status = url.searchParams.get("status");
      const listed = runs().filter((run) => (head ? run.head === head : run.status === status));
      return { total_count: listed.length, workflow_runs: listed.map(restRun) };
    }
    const commit = /^\/commits\/([0-9a-f]+)\/(check-runs|status)$/.exec(at);
    if (commit?.[2] === "status") return { statuses: control.statuses[commit[1] as string] ?? [] };
    if (commit) {
      const checks = runs()
        .filter((run) => run.head === commit[1])
        .flatMap((run) =>
          run.jobs.map((job) => ({
            id: job.id,
            name: job.name,
            status: job.status,
            conclusion: job.conclusion,
            started_at: job.started,
            completed_at: job.completed,
            check_suite: { id: run.suite },
            app: { slug: "github-actions" },
            pull_requests: links(run),
          })),
        )
        .sort((a, b) => b.id - a.id);
      const others = runs()
        .filter((run) => run.head === commit[1])
        .flatMap((run) => pullState(run.pull).otherApp ?? [])
        .map((check) => ({
          ...otherAppsCheck(check),
          check_suite: { id: OTHER_SUITE },
          app: { slug: "vercel" },
          pull_requests: [],
        }));
      return {
        total_count: checks.length + others.length,
        check_runs: [...checks, ...others],
      };
    }
    const branch = /^\/git\/ref\/heads\/(.+)$/.exec(at);
    if (branch) {
      const name = decodeURIComponent(branch[1] as string);
      const run =
        runs().findLast((item) => item.branch === name) ??
        (name === "main" ? { head: "d".repeat(40) } : undefined);
      return run && { ref: `refs/heads/${name}`, object: { type: "commit", sha: run.head } };
    }
    if (at === "/pulls") {
      const named = url.searchParams.get("head");
      const open = url.searchParams.get("state") === "open";
      const run = runs().findLast(
        (item) =>
          item.pull &&
          `${owner}:${item.branch}` === named &&
          !(open && pullState(item.pull).state !== "open"),
      );
      return run ? [pull(run)] : [];
    }
    const numbered = /^\/pulls\/(\d+)$/.exec(at);
    if (numbered) {
      const run = runs().findLast((item) => item.pull === Number(numbered[1]));
      return run && pull(run);
    }
    if (at.startsWith("/rules/branches/"))
      return control.required.map((context) => ({
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context }] },
      }));
    if (at.startsWith("/branches/")) return { name: at.slice("/branches/".length) };
    if (at.endsWith("/annotations")) return [];
    return undefined;
  }

  const upper = (word: string | null) => word?.toUpperCase() ?? null;
  const checksOf = (jobs: readonly WatchedJob[], total = jobs.length) => ({
    totalCount: total,
    nodes: jobs.map((job) => ({
      databaseId: job.id,
      externalId: job.notAJob
        ? "coverage"
        : `aaaaaaaa-0000-4000-8000-${String(job.id).padStart(12, "0")}`,
      steps: {
        totalCount: job.steps ?? stepsOf(job).length,
        nodes: stepsOf(job).map((step) => ({
          ...step,
          status: upper(step.status),
          conclusion: upper(step.conclusion),
          startedAt: job.started,
          completedAt: job.completed,
        })),
      },
      name: job.name,
      status: upper(job.status),
      conclusion: upper(job.conclusion),
      startedAt: job.started,
      completedAt: job.completed,
    })),
  });
  const state = (run: WatchedRunFixture) => ({
    status: upper(run.status),
    conclusion: upper(run.conclusion),
    updatedAt: run.updated,
    checkRuns: checksOf(run.jobs, run.total),
    every: { totalCount: run.every ?? run.jobs.length * run.attempt },
    failed: checksOf(
      run.jobs.filter((job) => FAILED_CHECKS.has(upper(job.conclusion) ?? "")).slice(0, 10),
      run.jobs.filter((job) => FAILED_CHECKS.has(upper(job.conclusion) ?? "")).length,
    ),
  });

  function graphql(query: string, cost: number): unknown {
    const items: Record<string, unknown> = {};
    for (const [, alias, id] of query.matchAll(
      /(i\d+|run): resource\(url: "[^"]*\/runs\/(\d+)"/g,
    )) {
      const run = runs().find((item) => item.id === Number(id) && !item.leftOut);
      items[alias as string] = run
        ? {
            databaseId: run.answeredAs ?? run.id,
            runAttempt: run.attempt,
            updatedAt: run.updated,
            checkSuite: state(run),
          }
        : null;
    }
    for (const [, alias, sha] of query.matchAll(/(i\d+): object\(oid: "([0-9a-f]+)"/g)) {
      const at = runs().filter((run) => run.head === sha);
      items[alias as string] =
        at.length === 0 || at.some((run) => run.leftOut)
          ? null
          : {
              oid: sha,
              status: control.statuses[sha as string]
                ? {
                    // Its order is not REST's oldest first: live answers gave the later of two first.
                    contexts: (control.statuses[sha as string] as Record<string, string>[])
                      .toReversed()
                      .map((status) => ({
                        context: status.context,
                        state: upper(status.state ?? null),
                        description: status.description ?? null,
                        targetUrl: status.target_url ?? null,
                        createdAt: status.created_at,
                        updatedAt: status.updated_at,
                      })),
                  }
                : null,
              checkSuites: {
                totalCount: at.length,
                nodes: at.map((run) => ({
                  databaseId: run.suite,
                  app: { slug: "github-actions" },
                  matchingPullRequests: {
                    totalCount: links(run).length,
                    nodes: links(run).map(({ number }) => ({ number })),
                  },
                  workflowRun: { databaseId: run.id, runAttempt: run.attempt },
                  ...state(run),
                })),
              },
            };
    }
    for (const [, alias, id] of query.matchAll(/(i\d+): pullRequest\(number: (\d+)\)/g)) {
      const at = runs().filter((run) => run.pull === Number(id));
      const [run] = at;
      const is = pullState(Number(id));
      items[alias as string] =
        !run || is.leftOut
          ? null
          : {
              number: run.pull,
              state: is.merged ? "MERGED" : upper(is.state),
              isDraft: is.draft,
              updatedAt: is.updated,
              headRefOid: run.head,
              baseRefName: is.base,
              reviewDecision: null,
              mergeStateStatus: upper(is.mergeState),
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: run.head,
                      status: {
                        contexts: (
                          (control.statuses[run.head] ?? []) as Record<string, string>[]
                        ).map((status) => ({
                          context: status.context,
                          state: upper(status.state ?? null),
                          createdAt: status.created_at,
                        })),
                      },
                      checkSuites: {
                        totalCount: is.suites ?? at.length + (is.otherApp ? 1 : 0),
                        nodes: [
                          ...at.map((own) => ({
                            id: `CS_${own.suite}`,
                            app: { slug: "github-actions" },
                            status: upper(own.status),
                            conclusion: upper(own.conclusion),
                            updatedAt: own.updated,
                          })),
                          ...(is.otherApp
                            ? [
                                {
                                  id: `CS_${OTHER_SUITE}_${id}`,
                                  app: { slug: "vercel" },
                                  status: "COMPLETED",
                                  conclusion: "SUCCESS",
                                  updatedAt: CREATED,
                                },
                              ]
                            : []),
                        ],
                      },
                    },
                  },
                ],
              },
            };
    }
    if (query.includes("nodes(ids:"))
      items.nodes = [...query.matchAll(/"CS_\d+_(\d+)"/g)].map(([node, number]) => {
        const is = pullState(Number(number));
        const check = is.otherApp && otherAppsCheck(is.otherApp);
        return {
          id: JSON.parse(node),
          checkRuns: {
            totalCount: is.otherChecks ?? (check ? 1 : 0),
            nodes: check
              ? [
                  {
                    databaseId: check.id,
                    name: check.name,
                    status: upper(check.status),
                    conclusion: upper(check.conclusion),
                    startedAt: check.started_at,
                    completedAt: check.completed_at,
                    detailsUrl: "https://vercel.com/acme/meter",
                  },
                ]
              : [],
          },
        };
      });
    return {
      data: {
        ...(query.includes("rateLimit { cost }") ? { rateLimit: { cost } } : {}),
        ...(query.includes("repository(") ? { repository: items } : items),
      },
    };
  }

  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = `${url.pathname}${url.search}`;
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    const request = { method, path, counted: method === "GET" && url.host !== STORAGE, body };
    requests.push(request);
    const refused = await control.refuse(method, path, body);
    if (refused) return refused;
    if (url.host === STORAGE) return new Response(control.log(url.pathname));
    const log = /^.*\/actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (log)
      return new Response(null, {
        status: 302,
        headers: { location: `https://${STORAGE}/${log[1]}` },
      });
    if (method === "POST" && path.startsWith(`${REPO}/actions/`))
      return new Response(null, { status: 204 });
    const query = path === "/graphql" ? (JSON.parse(body) as { query: string }).query : undefined;
    const cost = query === undefined ? 1 : (control.limits?.points(query) ?? 1);
    const hour = query === undefined ? control.limits?.rest : control.limits?.graphql;
    const found = query === undefined ? rest(path) : graphql(query, cost);
    const text = JSON.stringify(found ?? { message: "Not Found" });
    const etag = `"${createHash("sha256").update(text).digest("hex")}"`;
    const json = { "content-type": "application/json; charset=utf-8", etag };
    if (method === "GET" && new Headers(init?.headers).get("if-none-match") === etag) {
      request.counted = false;
      return new Response(null, { status: 304, headers: { ...json, ...hour?.headers() } });
    }
    if (hour && !hour.spend(cost))
      return Response.json(
        { message: "API rate limit exceeded for user ID 1." },
        { status: 403, headers: { ...hour.headers(), "x-ratelimit-remaining": "0" } },
      );
    return new Response(text, {
      status: found === undefined ? 404 : 200,
      headers: { ...json, ...hour?.headers() },
    });
  };

  const forge = new GitHubForge(
    { kind: "github", host: "github.com", owner, name: PROJECT, dir: "/r" },
    {
      token: async () => "gho_fixture_owned_by_app",
      apiBaseUrl: "https://api.github.com",
      fetch: hearing(conditionalGets(answer as typeof fetch)),
    },
  );
  return { forge, requests, control, answer };
}
