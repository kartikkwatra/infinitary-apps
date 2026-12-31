import { ForgeMovedError, type GithubReadInput } from "../../forge";
import type { IntegrationEventItem, IntegrationEventSpec, IntegrationLook } from "../binding";

/**
 * GitHub's events (docs/integrations.md, "GitHub's events"): a workflow
 * run that fails, one that finishes, and one that succeeds, in one repository, read on the
 * app's tick through the captain's GitHub sign-in. Each item is one run by
 * its id, with the run's typed facts in its summary; what to do about it is
 * the rule's own words, never this file's.
 */

export const WORKFLOW_RUN_FAILED = "workflow_run_failed";
export const WORKFLOW_RUN_FINISHED = "workflow_run_finished";
export const WORKFLOW_RUN_SUCCEEDED = "workflow_run_succeeded";

// i18n-exempt: the agents' names for the filters; Settings shows the catalog's words
const FILTERS = [
  { name: "repository", label: "Repository (owner/name)", required: true },
  { name: "workflow", label: "Workflow (name or file; empty for every one)" },
  { name: "branch", label: "Branch (empty for every one)" },
] as const;

export const GITHUB_RUN_EVENTS: readonly IntegrationEventSpec[] = [
  {
    name: WORKFLOW_RUN_FAILED,
    // i18n-exempt: the agents' name for the event; Settings shows the catalog's words
    label: "A workflow run fails",
    description:
      "A GitHub Actions run in the repository fails: told once per run, at its first failed job while it still runs, or when it ends failed, timed out or unable to start, or cancelled after a job failed. Filter by workflow (its name, its file such as build.yml, or the file without .yml) and branch. The summary carries the run's id, workflow, branch, event, attempt, version, each failed job with its failed step, the newest passing run of that workflow on that branch and its version, and the run's page. Runs from a fork are left out. Only runs created after the rule starts listening are told, and a re-run keeps its run's creation time, so a run already going then, or a later re-run of one, may never be told.",
    every: 2,
    filters: FILTERS,
  },
  {
    name: WORKFLOW_RUN_FINISHED,
    // i18n-exempt: the agents' name for the event; Settings shows the catalog's words
    label: "A workflow run finishes",
    description:
      "A GitHub Actions run in the repository ends, whatever its conclusion: told once per run. Filter by workflow (its name, its file such as build.yml, or the file without .yml) and branch. The summary carries the run's id, workflow, branch, event, attempt, version and conclusion, each failed job with its failed step, the newest passing run of that workflow on that branch when this one did not pass, and the run's page. Runs from a fork are left out. Only runs created after the rule starts listening are told, and a re-run keeps its run's creation time, so a run already going then, or a later re-run of one, may never be told.",
    every: 2,
    filters: FILTERS,
  },
  {
    name: WORKFLOW_RUN_SUCCEEDED,
    // i18n-exempt: the agents' name for the event; Settings shows the catalog's words
    label: "A workflow run succeeds",
    description:
      "A GitHub Actions run in the repository ends with the conclusion success: told once per run; a run that ends any other way is never told. Filter by workflow (its name, its file such as build.yml, or the file without .yml) and branch. The summary carries the run's id, workflow, branch, event, attempt, version and conclusion, and the run's page. Runs from a fork are left out. Only runs created after the rule starts listening are told, and a re-run keeps its run's creation time, so a run already going then, or a later re-run of one, may never be told.",
    every: 2,
    filters: FILTERS,
  },
];

/** A read through the sign-in, answered as the gateway renders it. */
export type GithubLookRead = (input: GithubReadInput) => Promise<string>;

/**
 * Where a repository a rule names has moved, by the name as the rule saved
 * it in lower case: found once from GitHub's redirect, so later looks read
 * the new address at once rather than being redirected again.
 */
export type MovedRepositories = Map<string, string>;

type Run = {
  id: number;
  name?: string | null;
  path?: string | null;
  head_branch?: string | null;
  head_sha: string;
  status: string | null;
  conclusion: string | null;
  html_url?: string;
  created_at: string;
  run_attempt?: number;
  event?: string;
  workflow_id?: number;
  repository?: { full_name?: string };
  head_repository?: { full_name?: string } | null;
};

type Job = {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
};

/** Conclusions GitHub gives a run or job that did not pass for a reason of its own. */
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

export const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export async function get(read: GithubLookRead, path: string) {
  const text = await read({ path });
  let answer: { status?: number; body?: unknown; nextPath?: string | null };
  try {
    answer = JSON.parse(text);
  } catch {
    throw new Error(text);
  }
  if (typeof answer.status !== "number" || answer.status >= 300)
    throw new Error(`GitHub answered ${answer.status ?? "nothing"} for ${path}.`);
  return answer as { status: number; body: unknown; nextPath?: string | null };
}

async function every<T>(
  read: GithubLookRead,
  path: string,
  items: (body: unknown) => T[] | undefined,
): Promise<T[]> {
  const all: T[] = [];
  let next: string | null | undefined = path;
  while (next) {
    const page = await get(read, next);
    all.push(...(items(page.body) ?? []));
    next = page.nextPath;
  }
  return all;
}

/** A second-precision instant, as GitHub's `created` search takes it. */
export function instant(at: number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function sinceOf(cursor: string): string | undefined {
  try {
    const since = (JSON.parse(cursor) as { since?: unknown }).since;
    return typeof since === "string" && !Number.isNaN(Date.parse(since)) ? since : undefined;
  } catch {
    return undefined;
  }
}

export const cursorOf = (since: string) => JSON.stringify({ since });

/** The workflow filter names a run's workflow by its name, its file, or its file's stem. */
function workflowMatches(run: Run, workflow: string | undefined): boolean {
  if (!workflow) return true;
  const file = (run.path ?? "").split("@")[0]?.split("/").pop() ?? "";
  return [run.name ?? "", file, file.replace(/\.ya?ml$/, "")].includes(workflow);
}

/**
 * Look for one of GitHub's run events since the cursor. A first look
 * finds its place at now. Each look lists the repository's runs created
 * since the cursor; the cursor moves to the oldest matching run still
 * going, so it is read again until it is told, or else to the newest run
 * listed. A run is told by its id, so the rule's own record never sends it twice.
 * A repository that moved or was renamed is read at its new address, which
 * GitHub's redirect uses the repository id (docs/integrations.md, "GitHub's events").
 */
export async function lookForRuns(
  read: GithubLookRead,
  event: string,
  cursor: string | null,
  filter: Record<string, string> | undefined,
  now: number,
  moved: MovedRepositories = new Map(),
): Promise<IntegrationLook> {
  const named = filter?.repository?.trim() ?? "";
  if (!REPOSITORY.test(named))
    throw new Error("Name the repository as owner/name to listen to its workflow runs.");
  const workflow = filter?.workflow?.trim() || undefined;
  const branch = filter?.branch?.trim() || undefined;
  const since = cursor === null ? undefined : sinceOf(cursor);
  if (since === undefined)
    return {
      cursor: cursorOf(instant(now)),
      items: [],
      ...(cursor === null ? {} : { resynced: true }),
    };
  const query = new URLSearchParams({
    per_page: "10",
    exclude_pull_requests: "true",
    created: `>=${since}`,
  });
  if (branch) query.set("branch", branch);
  const list = (repository: string) =>
    every<Run>(
      read,
      `/repos/${repository}/actions/runs?${query}`,
      (body) => (body as { workflow_runs?: Run[] })?.workflow_runs,
    );
  let repository = moved.get(named.toLowerCase()) ?? named;
  let runs: Run[];
  try {
    runs = await list(repository);
  } catch (error) {
    const current = error instanceof ForgeMovedError ? await movedTo(read, error.path) : undefined;
    if (!current || current.toLowerCase() === repository.toLowerCase()) throw error;
    moved.set(named.toLowerCase(), current);
    repository = current;
    runs = await list(repository);
  }
  const base = `/repos/${repository}`;
  const items: IntegrationEventItem[] = [];
  const going: string[] = [];
  for (const run of runs) {
    const fork =
      run.head_repository?.full_name &&
      run.repository?.full_name &&
      run.head_repository.full_name !== run.repository.full_name;
    if (fork || !workflowMatches(run, workflow) || (branch && run.head_branch !== branch)) continue;
    const ended = run.status === "completed";
    if (event === WORKFLOW_RUN_FINISHED || event === WORKFLOW_RUN_SUCCEEDED) {
      if (!ended) {
        going.push(run.created_at);
        continue;
      }
      if (event === WORKFLOW_RUN_SUCCEEDED) {
        if (run.conclusion === "success") items.push(await told(read, base, run, [], ended));
        continue;
      }
      const jobs = run.conclusion === "success" ? [] : await failedJobs(read, base, run.id);
      items.push(await told(read, base, run, jobs, ended));
      continue;
    }
    if (ended) {
      // A run that stops its own jobs once one fails, such as a merge
      // batch's or an alpha cut's, ends cancelled: its failed job still
      // makes it a failed run. One cancelled with no failed job is not.
      if (FAILED.has(run.conclusion ?? "")) {
        items.push(await told(read, base, run, await failedJobs(read, base, run.id), ended));
      } else if (run.conclusion === "cancelled") {
        const jobs = await failedJobs(read, base, run.id);
        if (jobs.length > 0) items.push(await told(read, base, run, jobs, ended));
      }
      continue;
    }
    // A run still going is told at its first failed job.
    const jobs = run.status === "in_progress" ? await failedJobs(read, base, run.id) : [];
    if (jobs.length > 0) items.push(await told(read, base, run, jobs, ended));
    else going.push(run.created_at);
  }
  const listed = runs.map((run) => run.created_at).sort();
  const next = going.sort()[0] ?? listed.at(-1) ?? since;
  return { cursor: cursorOf(next), items };
}

/** A moved repository's owner/name now, read from the repository id in its redirect. */
export async function movedTo(read: GithubLookRead, path: string): Promise<string | undefined> {
  const number = path.match(/^\/repositories\/(\d+)/)?.[1];
  if (!number) return undefined;
  const page = await get(read, `/repositories/${number}`);
  const name = (page.body as { full_name?: unknown })?.full_name;
  return typeof name === "string" && REPOSITORY.test(name) ? name : undefined;
}

async function failedJobs(read: GithubLookRead, base: string, runId: number): Promise<Job[]> {
  const jobs = await every<Job>(
    read,
    `${base}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
    (body) => (body as { jobs?: Job[] })?.jobs,
  );
  return jobs.filter((job) => FAILED.has(job.conclusion ?? ""));
}

async function newestPassing(
  read: GithubLookRead,
  base: string,
  run: Run,
): Promise<Run | undefined> {
  if (run.workflow_id === undefined) return undefined;
  const query = new URLSearchParams({
    status: "success",
    per_page: "1",
    exclude_pull_requests: "true",
  });
  if (run.head_branch) query.set("branch", run.head_branch);
  const page = await get(read, `${base}/actions/workflows/${run.workflow_id}/runs?${query}`);
  return (page.body as { workflow_runs?: Run[] })?.workflow_runs?.[0];
}

/** One run as its item: its id, and its typed facts in one line. */
async function told(
  read: GithubLookRead,
  base: string,
  run: Run,
  jobs: Job[],
  ended: boolean,
): Promise<IntegrationEventItem> {
  const where = [
    `Run ${run.id} of workflow "${run.name ?? "unnamed"}"`,
    run.path ? ` (${run.path.split("@")[0]})` : "",
    ` in ${base.slice("/repos/".length)}`,
    run.head_branch ? ` on branch ${run.head_branch}` : "",
    run.event ? `, from ${run.event}` : "",
  ].join("");
  const state = ended
    ? `ended ${run.conclusion ?? "with no conclusion"}`
    : "has a failed job and is still running";
  const failed = jobs.length
    ? ` Failed jobs: ${jobs
        .map((job) => {
          const step = job.steps?.find((s) => FAILED.has(s.conclusion ?? ""));
          return step ? `${job.name} at step "${step.name}"` : job.name;
        })
        .join("; ")}.`
    : "";
  let passing = "";
  if (!(ended && run.conclusion === "success")) {
    const found = await newestPassing(read, base, run);
    passing = found
      ? ` Newest passing run of this workflow${run.head_branch ? ` on ${run.head_branch}` : ""}: ${found.id} at version ${found.head_sha}.`
      : ` No passing run of this workflow${run.head_branch ? ` on ${run.head_branch}` : ""} was found.`;
  }
  return {
    id: String(run.id),
    summary: `${where}: ${state}, attempt ${run.run_attempt ?? 1}, at version ${run.head_sha}.${failed}${passing}${run.html_url ? ` ${run.html_url}` : ""}`,
  };
}
