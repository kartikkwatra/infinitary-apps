import {
  allowanceResetOf,
  checkTimes,
  type ForgeChange,
  type ForgeChecks,
  type WatchedChecks,
  type WatchedRun,
} from "../../forge";
import { roundPoints } from "../../hostCalls";
import type { WorkflowJobLine, WorkflowRun } from "../../workflows";
import type { CheckRunJson, StatusJson, SuiteRunJson, VersionFacts } from "./checkReads";
import { FinishedRuns } from "./finishedRuns";
import { FAILED_JOB, type JobJson, type StepJson } from "./workflows";

/**
 * A round's reads of watched runs and pushed versions in batched GraphQL
 * requests (docs/forge.md, "Batched watch reads"), in place of two or three
 * REST reads each. A batched reading says what moved: the statuses. What
 * GraphQL cannot say as REST does (a run's name where its workflow sets
 * `run-name`, when a rerun started, which pull requests a run is linked to)
 * is read by REST once for each attempt and kept (`GitHubWatchFacts`).
 *
 * An item GitHub leaves out, cuts short or answers in a shape this cannot
 * read whole is left out of the answer, and its reader takes the REST reads.
 */

/** Runs one request asks about: 48 took 1.8 seconds and one point of the hour's 5,000. */
export const WATCHED_RUNS_A_REQUEST = 50;
/** Versions one request asks about, each with every check: 30 took 4.7 seconds of GitHub's 10. */
export const WATCHED_VERSIONS_A_REQUEST = 30;
/** Check suites read for one version; a version with more is left out. */
const SUITES = 20;
/** Checks read for one suite, GraphQL's largest page; a suite with more leaves its item out. */
const CHECKS = 100;
/** Runs whose fixed facts are read by REST at once, so 50 new runs are no burst GitHub refuses. */
const FACTS_AT_ONCE = 10;
/** Open pull requests read for one suite, only to notice that a run's links changed. */
const LINKED = 5;
/** Failed jobs of one finished run whose steps are read with it; a run with more is left out. */
const FAILED_JOBS = 10;
/** Steps read for one job, GraphQL's largest page. */
const STEPS = 100;
/** The versions whose fixed facts are kept, the least recently asked for going first. */
const KEPT_VERSIONS = 500;
/** The runs, each a few hundred bytes: a week's review lists thousands before it reads their jobs. */
const KEPT_RUNS = 10_000;

class KeptFacts<T> {
  private readonly kept = new Map<string, T>();

  constructor(private readonly most: number) {}

  async of(key: string, read: () => Promise<T | undefined>): Promise<T | undefined> {
    const value = this.kept.get(key) ?? (await read());
    if (value !== undefined) this.keep(key, value);
    return value;
  }

  keep(key: string, value: T): void {
    this.kept.delete(key);
    this.kept.set(key, value);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= this.most) break;
      this.kept.delete(oldest);
    }
  }
}

/** A run as REST names it, without the end that moves while it goes. */
type RunFacts = Omit<WorkflowRun, "finishedAt">;

/**
 * Facts that stay the same for a run's attempt, and the finished runs last
 * read, kept while the app runs. The app builds a new client per call, so the
 * home's wiring holds one of these for every client, as it holds the
 * conditional reads' store.
 */
export class GitHubWatchFacts {
  readonly versions = new KeptFacts<SuiteRunJson[]>(KEPT_VERSIONS);
  readonly finished = new FinishedRuns();
  private readonly runs = new KeptFacts<RunFacts>(KEPT_RUNS);

  runOf(page: string, id: number, attempt: number, read: () => Promise<WorkflowRun>) {
    return this.runs.of(runKey(page, id, attempt), async () => {
      const run = await read();
      return run.attempt === attempt ? factsOf(run) : undefined;
    });
  }

  keepRun(page: string, run: WorkflowRun): void {
    this.runs.keep(runKey(page, run.id, run.attempt), factsOf(run));
  }
}

function factsOf({ finishedAt: _, ...run }: WorkflowRun): RunFacts {
  return run;
}

/** GitHub reads an owner and name in any letter case. */
function runKey(page: string, id: number, attempt: number): string {
  return `${page.toLowerCase()}:${id}:${attempt}`;
}

type StepNode = {
  name?: string;
  number?: number;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
} | null;
type CheckNode = {
  databaseId?: number | null;
  externalId?: string | null;
  steps?: Listed<StepNode>;
  name?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
} | null;
type Listed<T> = { totalCount?: number; nodes?: (T | null)[] | null } | null;
type RunNode = {
  databaseId?: number | null;
  runAttempt?: number | null;
  checkSuite?: {
    status?: string;
    conclusion?: string | null;
    checkRuns?: Listed<CheckNode>;
    every?: { totalCount?: number } | null;
    failed?: Listed<CheckNode>;
  } | null;
} | null;
type FinishedNode = (NonNullable<RunNode> & { updatedAt?: string | null }) | null;
type SuiteNode = {
  databaseId?: number | null;
  status?: string;
  conclusion?: string | null;
  updatedAt?: string | null;
  app?: { slug?: string } | null;
  matchingPullRequests?: Listed<{ number?: number }>;
  workflowRun?: { databaseId?: number | null; runAttempt?: number | null } | null;
  checkRuns?: Listed<CheckNode>;
} | null;
type VersionNode = {
  oid?: string;
  status?: {
    contexts?: {
      context: string;
      state: string;
      description?: string | null;
      targetUrl?: string | null;
      createdAt?: string;
      updatedAt?: string;
    }[];
  } | null;
  checkSuites?: Listed<SuiteNode>;
} | null;

type WatchReads = {
  /** The project's page, such as `https://github.com/owner/name`, which names its runs. */
  page: string;
  owner: string;
  name: string;
  facts: GitHubWatchFacts;
  graphql: (query: string) => Promise<unknown>;
  run: (id: number) => Promise<WorkflowRun>;
  /** The REST list of the workflow runs at a version. */
  runsAt: (sha: string) => Promise<{ total_count?: number; workflow_runs?: SuiteRunJson[] } | null>;
  checks: (change: ForgeChange, facts: VersionFacts) => Promise<ForgeChecks>;
};

// i18n-exempt: part of a GraphQL query, never shown
const LATEST = `checkRuns(first: ${CHECKS}, filterBy: {checkType: LATEST})`;

// i18n-exempt: part of a GraphQL query, never shown
const FAILED = `failed: checkRuns(first: ${FAILED_JOBS}, filterBy: {checkType: LATEST, conclusions: [FAILURE, TIMED_OUT, STARTUP_FAILURE, ACTION_REQUIRED]})`;

// i18n-exempt: part of a GraphQL query, never shown
const JOB_STEPS = `steps(first: ${STEPS}) { totalCount nodes { name number status conclusion startedAt completedAt } }`;

/** GitHub Actions names each of its jobs' checks by a UUID; a check another tool added is no job. */
const ACTIONS_JOB = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The points the request itself costs, which a round of watches is paced by. */
// i18n-exempt: part of a GraphQL query, never shown
const COST = "rateLimit { cost }";

export class GitHubWatchReads {
  constructor(private readonly options: WatchReads) {}

  async runs(ids: readonly number[]): Promise<Map<number, WatchedRun>> {
    const read = new Map<number, WatchedRun>();
    for (const some of chunks(ids, WATCHED_RUNS_A_REQUEST)) {
      const asked = some.map(
        (id, at) =>
          // i18n-exempt: a GraphQL query sent to GitHub, never shown
          `i${at}: ${this.runAt(id)} { ... on WorkflowRun { databaseId runAttempt checkSuite { status conclusion ${LATEST} { totalCount nodes { databaseId name status conclusion } } } } }`,
      );
      const answer = await this.ask<Record<string, RunNode>>(
        `query { ${COST} ${asked.join(" ")} }`,
      );
      await Promise.all(
        some.map(async (id, at) => {
          const run = await this.runOf(id, answer?.[`i${at}`] ?? null);
          if (run) read.set(id, run);
        }),
      );
    }
    return read;
  }

  /**
   * The finished runs of `ids`, each with the jobs its REST list gives
   * (docs/forge.md, "Reading many runs together"). A run still going, and one
   * GitHub does not answer whole, is not in the answer. A rate limit ends no
   * run already answered: GraphQL and REST have an hour each, so either's
   * refusal leaves only the runs that needed it to the REST reads.
   */
  async finished(
    ids: readonly number[],
  ): Promise<Map<number, { run: WorkflowRun; jobs: JobJson[] }>> {
    const read = new Map<number, { run: WorkflowRun; jobs: JobJson[] }>();
    let limit: unknown;
    const factsRead = async (id: number) => {
      if (limit) throw limit;
      return this.options.run(id);
    };
    for (const some of chunks(ids, WATCHED_RUNS_A_REQUEST)) {
      const asked = some.map(
        (id, at) =>
          // i18n-exempt: a GraphQL query sent to GitHub, never shown
          `i${at}: ${this.runAt(id)} { ... on WorkflowRun { databaseId runAttempt updatedAt checkSuite { status conclusion ${LATEST} { totalCount nodes { databaseId externalId name status conclusion } } every: checkRuns(first: 1, filterBy: {checkType: ALL}) { totalCount } ${FAILED} { totalCount nodes { databaseId ${JOB_STEPS} } } } } }`,
      );
      const answer = await this.ask<Record<string, FinishedNode>>(
        `query { ${COST} ${asked.join(" ")} }`,
      ).catch(() => undefined);
      for (let from = 0; from < some.length; from += FACTS_AT_ONCE)
        await Promise.all(
          some.slice(from, from + FACTS_AT_ONCE).map(async (id, at) => {
            const node = answer?.[`i${from + at}`] ?? null;
            const run = await this.finishedOf(id, node, factsRead).catch((caught: unknown) => {
              limit = caught;
              return undefined;
            });
            if (run) read.set(id, run);
          }),
        );
    }
    return read;
  }

  /** Each job's steps in a run's attempt, by job, where GitHub answers them whole. */
  async steps(id: number, attempt: number): Promise<Map<number, StepJson[]>> {
    const answer = await this.ask<{ run?: RunNode }>(
      // i18n-exempt: a GraphQL query sent to GitHub, never shown
      `query { ${COST} run: ${this.runAt(id)} { ... on WorkflowRun { databaseId runAttempt checkSuite { ${LATEST} { totalCount nodes { databaseId ${JOB_STEPS} } } } } } }`,
    );
    const run = answer?.run;
    const read = new Map<number, StepJson[]>();
    if (run?.databaseId !== id || run.runAttempt !== attempt) return read;
    for (const job of whole(run.checkSuite?.checkRuns) ?? []) {
      const steps = wholeSteps(job?.steps);
      if (job?.databaseId && steps) read.set(job.databaseId, steps);
    }
    return read;
  }

  async versions(shas: readonly string[]): Promise<Map<string, WatchedChecks>> {
    const read = new Map<string, WatchedChecks>();
    const { owner, name } = this.options;
    for (const some of chunks(shas, WATCHED_VERSIONS_A_REQUEST)) {
      const asked = some.map(
        (sha, at) =>
          // i18n-exempt: a GraphQL query sent to GitHub, never shown
          `i${at}: object(oid: ${JSON.stringify(sha)}) { ... on Commit { oid status { contexts { context state description targetUrl createdAt updatedAt } } checkSuites(first: ${SUITES}) { totalCount nodes { databaseId status conclusion updatedAt app { slug } matchingPullRequests(first: ${LINKED}) { totalCount nodes { number } } workflowRun { databaseId runAttempt } ${LATEST} { totalCount nodes { databaseId name status conclusion startedAt completedAt } } } } } }`,
      );
      const answer = await this.ask<{ repository?: Record<string, VersionNode> | null }>(
        // i18n-exempt: a GraphQL query sent to GitHub, never shown
        `query { ${COST} repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${asked.join(" ")} } }`,
      );
      some.forEach((sha, at) => {
        const suites = suitesOf(sha, answer?.repository?.[`i${at}`] ?? null);
        if (!suites) return;
        let known: Promise<VersionFacts | undefined> | undefined;
        read.set(sha, async (change) => {
          known ??= this.factsOf(sha, suites);
          const facts = await known;
          return facts && this.options.checks(change, facts);
        });
      });
    }
    return read;
  }

  /**
   * One request's answer, or nothing when GitHub did not give one: each item
   * it asked about then takes the REST reads.
   */
  private async ask<T>(query: string): Promise<T | undefined> {
    const answer = (await unlessRefused(() => this.options.graphql(query))) as
      | (T & { rateLimit?: { cost?: number } | null })
      | undefined;
    const cost = answer?.rateLimit?.cost;
    if (cost !== undefined) roundPoints(cost);
    return answer;
  }

  private async runOf(id: number, node: RunNode): Promise<WatchedRun | undefined> {
    const suite = node?.checkSuite;
    const attempt = node?.runAttempt;
    const status = suite?.status?.toLowerCase();
    const checks = wholeChecks(suite?.checkRuns);
    if (node?.databaseId !== id || !suite || !attempt || !status || !checks) return undefined;
    const facts = await unlessRefused(() =>
      this.options.facts.runOf(this.options.page, id, attempt, () => this.options.run(id)),
    );
    if (!facts) return undefined;
    const jobs = checks
      .map(
        (check): WorkflowJobLine => ({
          id: check.id,
          name: check.name,
          status: check.status,
          conclusion: check.conclusion,
          failedAt: null,
        }),
      )
      .sort((a, b) => a.id - b.id);
    return {
      run: { ...facts, status, conclusion: suite.conclusion?.toLowerCase() ?? null },
      list: { jobs, total: jobs.length, complete: true },
    };
  }

  private runAt(id: number): string {
    // i18n-exempt: part of a GraphQL query, never shown
    return `resource(url: ${JSON.stringify(`${this.options.page}/actions/runs/${id}`)})`;
  }

  private async finishedOf(
    id: number,
    node: FinishedNode,
    factsRead: (id: number) => Promise<WorkflowRun>,
  ) {
    const suite = node?.checkSuite;
    const attempt = node?.runAttempt;
    if (node?.databaseId !== id || !attempt || suite?.status !== "COMPLETED") return undefined;
    const checks = whole(suite.checkRuns);
    const failed = whole(suite.failed);
    const { finishedAt } = checkTimes(null, node.updatedAt);
    if (!checks || !failed || finishedAt === undefined) return undefined;
    // GitHub does not say whether its latest checks leave out a job that shares
    // its name with another. A rerun lists every job again, so the count over
    // all attempts shows it, and a run whose attempts differ is read by REST.
    if (suite.every?.totalCount !== checks.length * attempt) return undefined;
    const steps = new Map(failed.map((job) => [job?.databaseId, wholeSteps(job?.steps)]));
    const facts = await unlessRefused(() =>
      this.options.facts.runOf(this.options.page, id, attempt, () => factsRead(id)),
    );
    if (!facts) return undefined;
    const jobs: JobJson[] = [];
    for (const check of checks) {
      const conclusion = check?.conclusion?.toLowerCase() ?? null;
      const itsSteps = steps.get(check?.databaseId);
      if (
        !check?.databaseId ||
        !check.name ||
        check.status !== "COMPLETED" ||
        !ACTIONS_JOB.test(check.externalId ?? "") ||
        (conclusion !== null && FAILED_JOB.has(conclusion) && !itsSteps)
      )
        return undefined;
      jobs.push({
        id: check.databaseId,
        run_id: id,
        head_sha: facts.headSha,
        run_attempt: attempt,
        name: check.name,
        status: "completed",
        conclusion,
        ...(itsSteps ? { steps: itsSteps } : {}),
      });
    }
    jobs.sort((a, b) => a.id - b.id);
    const conclusion = suite.conclusion?.toLowerCase() ?? null;
    return { run: { ...facts, status: "completed", conclusion, finishedAt }, jobs };
  }

  /** The version in the shape the REST reads give it, the runs' own facts from the kept list. */
  private async factsOf(sha: string, version: Suites): Promise<VersionFacts | undefined> {
    const { page, facts, runsAt } = this.options;
    const runs = new Map(version.runs.map((run) => [run.id, run]));
    const marks = version.runs.map((run) => `${run.id}:${run.attempt}:${run.linked}`).sort();
    const listed = await unlessRefused(() =>
      facts.versions.of(`${page}:${sha}:${marks.join()}`, async () => {
        const list = await runsAt(sha);
        const items = list?.workflow_runs ?? [];
        const same =
          (list?.total_count ?? items.length) === runs.size &&
          items.length === runs.size &&
          items.every((run) => run.id && runs.get(run.id)?.attempt === run.run_attempt);
        return same ? items : undefined;
      }),
    );
    if (!listed) return undefined;
    return {
      checkRuns: version.checkRuns,
      statuses: version.statuses,
      workflows: listed.map((run) => {
        const now = runs.get(run.id as number);
        return now
          ? { ...run, status: now.status, conclusion: now.conclusion, updated_at: now.updatedAt }
          : run;
      }),
    };
  }
}

/**
 * A read's answer, or nothing when GitHub refused or failed it, which leaves
 * what was asked to the REST reads. A rate limit is thrown, since those reads
 * would meet it too.
 */
async function unlessRefused<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (caught) {
    if (allowanceResetOf(caught) !== undefined) throw caught;
    console.warn("[forge] a batched watch read was not answered:", caught);
    return undefined;
  }
}

type Suites = {
  checkRuns: CheckRunJson[];
  statuses: StatusJson[];
  runs: {
    id: number;
    attempt: number;
    linked: string;
    status: string;
    conclusion: string | null;
    updatedAt: string | null;
  }[];
};

/** A version's suites read whole, or nothing. */
function suitesOf(sha: string, node: VersionNode): Suites | undefined {
  const suites = whole(node?.checkSuites);
  if (node?.oid !== sha || !suites) return undefined;
  const read: Suites = { checkRuns: [], statuses: [], runs: [] };
  for (const suite of suites) {
    const checks = wholeChecks(suite?.checkRuns);
    const pulls = whole(suite?.matchingPullRequests);
    const status = suite?.status?.toLowerCase();
    if (!suite?.databaseId || !checks || !pulls || !status) return undefined;
    const suiteId = suite.databaseId;
    const numbers = pulls.flatMap((pull) => (pull?.number ? [{ number: pull.number }] : []));
    read.checkRuns.push(
      ...checks.map((check) => ({
        ...check,
        check_suite: { id: suiteId },
        ...(suite.app?.slug ? { app: { slug: suite.app.slug } } : {}),
        pull_requests: numbers,
      })),
    );
    if (!suite.workflowRun) continue;
    const { databaseId, runAttempt } = suite.workflowRun;
    if (!databaseId || !runAttempt) return undefined;
    read.runs.push({
      id: databaseId,
      attempt: runAttempt,
      linked: numbers.map((pull) => pull.number).join(","),
      status,
      conclusion: suite.conclusion?.toLowerCase() ?? null,
      updatedAt: suite.updatedAt ?? null,
    });
  }
  // REST lists a version's checks newest first, across its suites.
  read.checkRuns.sort((a, b) => (b.id as number) - (a.id as number));
  read.statuses = (node.status?.contexts ?? []).map((status) => ({
    context: status.context,
    state: status.state.toLowerCase(),
    description: status.description ?? null,
    target_url: status.targetUrl ?? null,
    ...(status.createdAt ? { created_at: status.createdAt } : {}),
    ...(status.updatedAt ? { updated_at: status.updatedAt } : {}),
  }));
  return read;
}

/** Every item of a list GitHub answered whole: none missing past the page or refused inside it. */
function whole<T>(listed: Listed<T> | undefined): T[] | undefined {
  const nodes = listed?.nodes;
  if (!nodes || listed.totalCount !== nodes.length || nodes.includes(null)) return undefined;
  return nodes as T[];
}

/** A job's steps as its REST read gives them, or nothing when some are missing. */
function wholeSteps(listed: Listed<StepNode> | undefined): StepJson[] | undefined {
  return whole(listed)?.map((step) => ({
    name: step?.name ?? "",
    status: step?.status?.toLowerCase() ?? "",
    conclusion: step?.conclusion?.toLowerCase() ?? null,
    number: step?.number ?? 0,
    started_at: step?.startedAt ?? null,
    completed_at: step?.completedAt ?? null,
  }));
}

function wholeChecks(listed: Listed<CheckNode> | undefined) {
  const checks = (whole(listed) ?? [null]).map((check) =>
    check?.databaseId && check.name && check.status
      ? {
          id: check.databaseId,
          name: check.name,
          status: check.status.toLowerCase(),
          conclusion: check.conclusion?.toLowerCase() ?? null,
          started_at: check.startedAt ?? null,
          completed_at: check.completedAt ?? null,
        }
      : undefined,
  );
  const read = checks.filter((check) => check !== undefined);
  return read.length === checks.length ? read : undefined;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const all: T[][] = [];
  for (let from = 0; from < items.length; from += size) all.push(items.slice(from, from + size));
  return all;
}
