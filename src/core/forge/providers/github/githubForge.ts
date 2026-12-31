import type { MergeWay, MergeWays } from "@shared/batches";
import { CONTRIBUTION_MERGE_REFUSAL } from "@shared/contributions";
import { settingFrom } from "@shared/envSettings";
import { branchComparePage, forgePlace, GITHUB_COM, isGitHubEnterpriseCloud } from "@shared/forge";
import { notSignedInText } from "@shared/forges";
import { pullAuthor, withAuthor } from "@shared/mergeReview";
import type { PullReviewer } from "@shared/pullReview";
import { requestAbort } from "../../../session/requestLimit";
import {
  type ApiProject,
  type ForgeApi,
  type ForgeApiResponse,
  fetchWithin,
  gatewayAnswerBytes,
  nextPagePath,
  parseApiRequest,
} from "../../api";
import { keptAnswers } from "../../callOwners";
import { FirstReads } from "../../firstReads";
import {
  type Forge,
  ForgeBranchMissing,
  type ForgeChange,
  type ForgeChecks,
  type ForgeComment,
  ForgeError,
  type ForgeLocation,
  ForgeMovedError,
  type ForgeProject,
  type ForgePull,
  type ForgePullComment,
  type ForgePullOptions,
  type ForgeRuleset,
  type ForgeSkipMerge,
  ForgeWriteError,
  isFullCommitId,
  isSignInForgeFailure,
  type KeptAnswers,
  type MergeAnswer,
  type ProjectReading,
  SEND_DRAFT_OPERATION,
  type TeamQueueLeftovers,
  type WhichChange,
  whichOf,
} from "../../forge";
import { answerOfResponse } from "./answers";
import { GitHubAttachments, githubStoryDestination } from "./attachments";
import { GitHubChecks } from "./checkReads";
import { CODEOWNERS_PATHS, codeOwnersFor, parseCodeOwners } from "./codeOwners";
import { readCommitFiles, readOwnComments, readPullComments } from "./comments";
import { GitHubContributions } from "./contributions";
import { GitHubDownloads } from "./downloads";
import { answerFailureOf, failureOf, graphqlDataOf, unansweredFailureOf } from "./failures";
import { GitHubMergeRules } from "./mergeRules";
import { GitHubMerges } from "./merges";
import { EXPLAINED_OPEN_REFUSALS, readOpenRefusalFacts } from "./openRefusal";
import { readProjectAccess } from "./projectAccess";
import { findGitHubProject, listGitHubProjects } from "./projects";
import {
  changeOf,
  changeWriteError,
  labelOf,
  numbered,
  type PullJson,
  type PullStateJson,
  readinessOf,
} from "./pulls";
import { checksReadRecord } from "./recordChecks";
import { GitHubReleaseUploads, githubUploadOrigin } from "./releaseUploads";
import { REVIEW_QUERY, type ReviewReading, readReview } from "./reviews";
import { GitHubRunCalls } from "./runCalls";
import { readTeamQueueLeftovers } from "./teamQueueFiles";
import {
  GitHubWaitingAnswers,
  GitHubWaitingPulls,
  keepsChange,
  keepsChecks,
  keepsPull,
} from "./waitingPulls";
import { GitHubWatchFacts, GitHubWatchReads } from "./watchReads";
import { GitHubWorkflows } from "./workflows";

/**
 * GitHub over its REST API (git integration PR 1.1), with the app's own
 * GitHub sign-in as a bearer token (PR 1.2: the device flow in `./oauth.ts`,
 * the store in `../../signIns.ts`). The composition root binds every
 * project on GitHub to one of these; nothing else on this Mac - no other
 * program's sign-in - is ever read.
 *
 * Reads checks and workflow identity as GitHub reports them.
 * Readiness, supersession and repair settlement are crew declarations.
 */

export { githubUploadOrigin };
export const GITHUB_API_URL = "https://api.github.com";
/** GitHub's page size for a list read that names no `per_page`. */
const GITHUB_DEFAULT_PER_PAGE = 30;
/**
 * GitHub's forward cursor. Its issue listing's next link names `after` with a
 * `page` it ignores: INF-16131's read of `page=48&per_page=1` beside an
 * `after` answered the issue right after that cursor. `before` stays a page
 * placed by number, since notifications take it as a time beside `page`.
 */
const GITHUB_CURSOR_PARAMS = ["after"] as const;
const API_VERSION = "2022-11-28";

/** GitHub lists at most 3,000 files of a pull request, 100 to a page. */
const MAX_PULL_FILE_PAGES = 30;
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The API base: `INFINITARY_GITHUB_API_URL` in dev and e2e only, gated exactly
 * like the quota sensor's endpoint overrides, so a packaged app can never
 * be pointed anywhere but GitHub.
 */
export function githubApiBaseUrl(options: { packaged: boolean; env?: NodeJS.ProcessEnv }): string {
  const override = settingFrom(options.env ?? process.env, "GITHUB_API_URL")?.trim();
  return !options.packaged && override ? override.replace(/\/+$/, "") : GITHUB_API_URL;
}

/**
 * The API of any GitHub host (`docs/forge.md`, "GitHub Enterprise"):
 * github.com's own (`githubApiBaseUrl`); a GitHub Enterprise Cloud host's
 * `api.<name>.ghe.com`; any other GitHub Enterprise host's `/api/v3`.
 * `INFINITARY_GITHUB_ENTERPRISE_API_URL` stands in for every enterprise host's
 * API in dev and e2e only, gated like the github.com override.
 */
export function githubApiBaseFor(
  host: string,
  options: { packaged: boolean; env?: NodeJS.ProcessEnv },
): string {
  if (host === GITHUB_COM) return githubApiBaseUrl(options);
  const override = settingFrom(options.env ?? process.env, "GITHUB_ENTERPRISE_API_URL")?.trim();
  if (!options.packaged && override) return override.replace(/\/+$/, "");
  return isGitHubEnterpriseCloud(host) ? `https://api.${host}` : `https://${host}/api/v3`;
}

/** GitHub's GraphQL address beside a REST API base: `/api/graphql` on a GitHub Enterprise Server. */
export function githubGraphqlUrl(apiBase: string): string {
  const base = apiBase.replace(/\/+$/, "");
  return base.endsWith("/api/v3") ? `${base.slice(0, -"/v3".length)}/graphql` : `${base}/graphql`;
}

export type GitHubForgeOptions = {
  /** The person's GitHub sign-in, read at call time; undefined = not signed in. */
  token: () => Promise<string | undefined>;
  /**
   * GitHub refused the sign-in (a 401). The sign-in service asks GitHub
   * again before anything says "sign in again": one refusal is a reason to
   * look, the health read is the proof.
   */
  onSignInRejected?: () => void;
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  /** The wait between reads of an asynchronous merge's result; a test's stand-in skips it. */
  sleep?: (ms: number) => Promise<void>;
  /** What the batched watch reads keep of each run's attempt; absent, this client keeps its own. */
  watchFacts?: GitHubWatchFacts;
  /** The waiting pull requests' last answers; absent, this client keeps its own. */
  waitingAnswers?: GitHubWaitingAnswers;
  /** When the app first read each pull request version; absent, this client keeps its own. */
  firstReads?: FirstReads;
};

/**
 * The most check pages a reading follows (100 per page). A suite past that
 * is not read as complete: one pending item stands for the rest, so a
 * reading the app could not finish never reads green.
 */
const MAX_CHECK_PAGES = 10;

export class GitHubForge implements Forge {
  readonly kind = "github" as const;
  readonly host: string | null;
  /** "GitHub", or a GitHub Enterprise host's own address. */
  readonly place: string;
  readonly hasChecks = true;
  readonly workflows: GitHubWorkflows;
  readonly attachments?: GitHubAttachments;
  readonly api: ForgeApi;
  private readonly base: string;
  private readonly fetcher: typeof fetch;
  private readonly downloads: GitHubDownloads;
  private readonly uploads: GitHubReleaseUploads;
  private readonly watchFacts: GitHubWatchFacts;
  private readonly waitingAnswers: GitHubWaitingAnswers;
  private readonly runCalls: GitHubRunCalls;
  private readonly firstReads: FirstReads;
  private readonly merges: GitHubMerges;
  private readonly mergeRules: GitHubMergeRules;

  constructor(
    readonly location: ForgeLocation,
    private readonly options: GitHubForgeOptions,
  ) {
    this.host = location.host;
    this.place = forgePlace({ kind: "github", host: location.host ?? GITHUB_COM }) ?? "GitHub";
    this.api = {
      place: this.place,
      defaultPerPage: GITHUB_DEFAULT_PER_PAGE,
      cursorParams: GITHUB_CURSOR_PARAMS,
      route: (method, raw, bodyBytes) => parseApiRequest(method, raw, this.apiProject(), bodyBytes),
      nextPath: (link, from) => nextPagePath(link, this.base, this.apiProject(), from),
      call: (method, path, body) =>
        this.runCalls.through(method, path, () => this.apiCall(method, path, body)),
      releaseUpload: (raw, filename) => this.uploads.releaseUploadRoute(raw, filename),
      upload: (route, file) => this.uploads.uploadRelease(route, file),
      repositoryById: (id) => this.repositoryById(id),
    };
    this.base = (options.apiBaseUrl ?? GITHUB_API_URL).replace(/\/+$/, "");
    this.fetcher = options.fetch ?? fetch;
    this.watchFacts = options.watchFacts ?? new GitHubWatchFacts();
    this.waitingAnswers = options.waitingAnswers ?? new GitHubWaitingAnswers();
    this.firstReads = options.firstReads ?? new FirstReads();
    const wire = {
      base: this.base,
      place: this.place,
      host: this.host,
      fetch: this.fetcher,
      token: () => options.token(),
    };
    this.downloads = new GitHubDownloads({
      ...wire,
      onSignInRejected: () => options.onSignInRejected?.(),
    });
    this.uploads = new GitHubReleaseUploads({
      ...wire,
      apiProject: () => this.apiProject(),
      canonicalBase: () => githubApiBaseFor(this.host ?? GITHUB_COM, { packaged: true }),
      readAnswer: (response) => this.readAnswer(response),
    });
    if (location.host === GITHUB_COM && location.owner && location.name) {
      this.attachments = new GitHubAttachments({
        fullName: `${location.owner}/${location.name}`,
        token: options.token,
        readRepository: async () => {
          const answer = await this.apiCall("GET", this.repoPath());
          if (answer.status !== 200)
            throw new ForgeError(
              answer.status === 401 ? "sign-in" : answer.status === 403 ? "permission" : "refused",
              `GitHub did not confirm the evidence destination (${answer.status}).`,
            );
          return JSON.parse(answer.body) as unknown;
        },
        uploadBaseUrl: this.uploads.uploadOrigin(),
        fetch: this.fetcher,
        // A key GitHub still answers for makes the upload's 401 a permission;
        // the read's own 401 asks the health service to look again.
        unauthorized: async () => {
          const answer = await this.apiCall("GET", "/user").catch(() => undefined);
          if (answer === undefined) options.onSignInRejected?.();
          return answer?.status === 200 ? "permission" : "sign-in";
        },
        readAttachment: (url, maxBytes) =>
          this.downloads.attachmentBytes(url, maxBytes, this.uploads.standIn()),
      });
    }
    this.runCalls = new GitHubRunCalls(this.watchFacts, {
      host: this.host ?? GITHUB_COM,
      project: () => this.apiProject(),
      signIn: () => (this as Forge).signInStamp?.(),
      reads: () => this.watchReads,
    });
    this.merges = new GitHubMerges({
      place: this.place,
      repoPath: () => this.repoPath(),
      requireMaintainer: () => this.requireMaintainer(),
      request: (method, path, body, version) => this.request(method, path, body, version),
      sleep: options.sleep,
    });
    this.mergeRules = new GitHubMergeRules({
      place: this.place,
      repoPath: () => this.repoPath(),
      read: (path) => this.request("GET", path),
    });
    this.workflows = new GitHubWorkflows(
      () => this.repoPath(),
      (path) => this.request("GET", path),
      (path, maxBytes) => this.downloads.downloadBytes(path, maxBytes),
      (path, size) => this.downloads.archiveRanges(path, size),
      () => this.defaultBranch(),
      this.runCalls,
    );
  }

  get contributions() {
    return new GitHubContributions(this.repoPath(), async (method, path, body) => {
      if (method !== "POST") return this.request(method, path, body);
      let attempted = false;
      let refused = false;
      try {
        return await this.request(
          method,
          path,
          body,
          API_VERSION,
          () => {
            attempted = true;
          },
          undefined,
          (status) => {
            refused = [400, 401, 403, 404, 405, 409, 413, 415, 422, 429].includes(status);
          },
        );
      } catch (error) {
        throw new ForgeWriteError(
          !attempted || refused ? "failed" : "uncertain",
          error instanceof ForgeError ? error.failure : "transient",
          error instanceof ForgeError
            ? error.message
            : `${this.place}'s fork-creation answer could not be read.`,
        );
      }
    });
  }

  private requireMaintainer(): void {
    if (this.location.source) throw new ForgeError("permission", CONTRIBUTION_MERGE_REFUSAL);
  }

  private sourcePath(): string {
    return this.location.source ? `/repos/${this.location.source.fullName}` : this.repoPath();
  }

  async storyDestination() {
    const fullName = `${this.location.owner}/${this.location.name}`;
    const destination = githubStoryDestination(
      await this.request("GET", this.repoPath()),
      fullName,
      this.host ?? GITHUB_COM,
      this.location.source ? "describe" : "upload",
    );
    return {
      ...destination,
      format: this.kind,
      ...(this.location.source ? { media: "card-only" as const } : {}),
    };
  }

  /**
   * Every repo the sign-in lists, newest change first, 100 a page up to
   * `MAX_LISTED_PROJECTS`; `complete` is false when GitHub had more.
   */
  async listProjects(): Promise<ForgeProject[]> {
    return (await this.listProjectsPaged()).projects;
  }

  listProjectsPaged(): Promise<{ projects: ForgeProject[]; complete: boolean }> {
    return listGitHubProjects((path) => this.request("GET", path));
  }

  findProject(fullName: string): Promise<ForgeProject | null> {
    return findGitHubProject(fullName, (path) => this.request("GET", path));
  }

  /** What GitHub says of this sign-in and the project, naming an organization that stops it. */
  projectAccess(): Promise<ProjectReading> {
    const { owner, name } = this.location;
    if (!owner || !name) return Promise.resolve({ reads: "unknown" });
    return readProjectAccess({
      host: this.host ?? GITHUB_COM,
      owner,
      name,
      get: (path) => this.apiCall("GET", path),
    });
  }

  async defaultBranch(): Promise<string> {
    const repo = (await this.request("GET", this.repoPath())) as { default_branch?: string };
    if (!repo.default_branch) throw new ForgeError("not-found", "GitHub named no default branch");
    return repo.default_branch;
  }

  private async repositoryById(id: string) {
    const repo = (await this.request("GET", `/repositories/${encodeURIComponent(id)}`)) as {
      full_name?: string;
      default_branch?: string;
    };
    const [owner, name] = repo.full_name?.split("/") ?? [];
    if (!owner || !name || !repo.default_branch)
      throw new ForgeError("not-found", "GitHub named no repository or no default branch");
    return { owner, name, defaultBranch: repo.default_branch };
  }

  async openChange(input: {
    branch: string;
    title: string;
    body: string;
    draft?: boolean;
    base?: string;
  }): Promise<ForgeChange> {
    const base =
      input.base ??
      (await this.defaultBranch().catch((error: unknown) => {
        throw new ForgeWriteError(
          "failed",
          error instanceof ForgeError ? error.failure : "transient",
          "Could not read the base branch; no pull request was sent.",
        );
      }));
    const answer = await this.apiCall(
      "POST",
      `${this.repoPath()}/pulls`,
      JSON.stringify({
        title: input.title,
        head: this.location.source
          ? `${this.location.source.fullName.split("/")[0]}:${input.branch}`
          : input.branch,
        ...(this.location.source
          ? { head_repo: this.location.source.fullName.split("/").at(-1) }
          : {}),
        base,
        body: input.body,
        ...(input.draft ? { draft: true } : {}),
      }),
    );
    if (answer.status !== 201) {
      const refused = changeWriteError(answer.status, "opening the pull request", answer.body);
      if (!EXPLAINED_OPEN_REFUSALS.includes(answer.status)) throw refused;
      const facts = await readOpenRefusalFacts({
        branchRef: () =>
          this.apiCall(
            "GET",
            `${this.sourcePath()}/git/ref/heads/${encodeURIComponent(input.branch)}`,
          ),
        read: (path) => this.request("GET", path),
        viewerLogin: () => this.viewerLogin(),
        repoPath: this.repoPath(),
      }).catch(() => undefined);
      throw new ForgeWriteError(refused.outcome, refused.failure, refused.message, facts);
    }
    return changeOf(JSON.parse(answer.body) as PullJson, input.branch);
  }

  private checkReads(change: Pick<ForgeChange, "headRepo">): GitHubChecks {
    return new GitHubChecks({
      place: this.place,
      repoPath: this.repoPath(),
      source:
        change.headRepo ??
        this.location.source?.fullName ??
        `${this.owner()}/${this.location.name}`,
      read: (path) => this.request("GET", path),
      pages: (path, itemsOf) => this.pages(path, itemsOf),
      firstRead: (version, now) =>
        this.firstReads.of(`${this.host ?? GITHUB_COM}${this.repoPath()}#${version}`, now),
    });
  }

  checks(change: ForgeChange, movedPast?: string): Promise<ForgeChecks> {
    const { batch, branch, headRepo, base, headSha } = change;
    const call = ["checks", batch, branch, headRepo, base, headSha, movedPast];
    const read = () => this.checkReads(change).read(change, movedPast);
    return this.unlessKept(change.number, call, read, keepsChecks);
  }

  /** The pull requests of `numbers` that need no whole read (`./waitingPulls.ts`). */
  waitingPulls(numbers: readonly number[]): Promise<Map<number, KeptAnswers>> {
    return new GitHubWaitingPulls({
      owner: this.owner(),
      name: this.location.name as string,
      answers: this.waitingAnswers,
      keyOf: (number) => this.waitingKey(number),
      graphql: (query) => this.graphql(query),
      asksOf: (base) => this.checkReads({}).asksOf(base),
    }).ask(numbers);
  }

  /** The fork is named too: a branch is looked for, and its runs are matched, in the location's own. */
  private waitingKey(number: number): string {
    const signIn = (this as Forge).signInStamp?.() ?? "";
    return [this.base, this.repoPath(), this.sourcePath(), number, signIn].join(" ").toLowerCase();
  }

  /** One read of a pull request, or what its last whole read said while a quiet pass may say so. */
  private unlessKept<T>(
    number: number | undefined,
    call: readonly unknown[],
    read: () => Promise<T>,
    keeps: (value: T) => boolean,
  ): Promise<T> {
    const kept = number === undefined ? undefined : keptAnswers();
    if (number === undefined || kept?.of !== this.waitingKey(number)) return read();
    return kept.answer(JSON.stringify(call), read, keeps);
  }

  private get watchReads(): GitHubWatchReads {
    return new GitHubWatchReads({
      page: this.runCalls.page(),
      owner: this.owner(),
      name: this.location.name as string,
      facts: this.watchFacts,
      graphql: (query) => this.graphql(query),
      run: (id) => this.workflows.run(id),
      runsAt: async (sha) =>
        (await this.request(
          "GET",
          `${this.repoPath()}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`,
        )) as Awaited<ReturnType<ConstructorParameters<typeof GitHubWatchReads>[0]["runsAt"]>>,
      checks: (change, facts) => this.checkReads(change).read(change, undefined, facts),
    });
  }

  async watchedRuns(ids: readonly number[]) {
    return this.watchReads.runs(ids);
  }

  async watchedChecks(versions: readonly string[]) {
    return this.watchReads.versions(versions);
  }

  /** A GraphQL query's data, whatever items in it GitHub refused; a refusal of the whole query throws. */
  private async graphql(query: string): Promise<unknown> {
    let headers = new Headers();
    const answer = await this.request(
      "POST",
      "/graphql",
      { query },
      API_VERSION,
      undefined,
      githubGraphqlUrl(this.base),
      (_status, observed) => {
        headers = observed;
      },
    );
    return graphqlDataOf(answer, headers, this.place);
  }

  async runsRunning(): Promise<{ id: number; head: string }[]> {
    const read = (await this.request(
      "GET",
      `${this.repoPath()}/actions/runs?status=in_progress&per_page=100`,
    )) as { workflow_runs?: { id?: unknown; head_sha?: unknown }[] } | null;
    if (!Array.isArray(read?.workflow_runs))
      throw new ForgeError("transient", `${this.place} did not list the project's runs.`);
    return read.workflow_runs.flatMap((run) =>
      typeof run.id === "number" && typeof run.head_sha === "string"
        ? [{ id: run.id, head: run.head_sha }]
        : [],
    );
  }

  async cancelChecks(change: ForgeChange): Promise<void> {
    await this.checkReads(change).cancel(change, async (run) => {
      let status: number | undefined;
      try {
        await this.request(
          "POST",
          `${this.repoPath()}/actions/runs/${run}/cancel`,
          undefined,
          API_VERSION,
          undefined,
          undefined,
          (observed) => {
            status = observed;
          },
        );
      } catch (caught) {
        // GitHub answers 409 for a run that finished between the reading and the cancel.
        if (status !== 409) throw caught;
      }
    });
  }

  async branchChecks(into?: string): Promise<{ sha: string; checks: ForgeChecks }> {
    const branch = into ?? (await this.defaultBranch());
    const sha = await this.readBranchHead(branch, this.repoPath());
    return { sha, checks: await this.checks({ branch, headSha: sha, url: null }) };
  }

  async branchHead(branch: string): Promise<string> {
    return this.readBranchHead(branch, this.sourcePath());
  }

  private async readBranchHead(branch: string, project: string): Promise<string> {
    const path = `${project}/git/ref/heads/${encodeURIComponent(branch)}`;
    const answer = await this.apiCall("GET", path);
    if (answer.status === 404) throw new ForgeBranchMissing(this.place);
    if (answer.status !== 200) throw answerFailureOf(answer, "GET", path, this.place);
    const value = JSON.parse(answer.body) as { object?: { type?: string; sha?: string } };
    if (value.object?.type !== "commit" || !/^[0-9a-f]{40,64}$/.test(value.object.sha ?? ""))
      throw new ForgeError("refused", "GitHub did not confirm the branch's code version.");
    return value.object.sha as string;
  }

  async updateChangeBody(change: ForgeChange, body: string, title?: string): Promise<void> {
    const path = `${this.repoPath()}/pulls/${numbered(change)}`;
    const fresh = await this.apiCall("GET", path).catch((error: unknown) => {
      throw new ForgeWriteError(
        "failed",
        error instanceof ForgeError ? error.failure : "transient",
        "Could not reread the pull request; no description was sent.",
      );
    });
    if (fresh.status !== 200)
      throw new ForgeWriteError(
        "failed",
        "refused",
        "Could not reread the pull request before replacing its description.",
      );
    let pull: PullStateJson;
    try {
      pull = JSON.parse(fresh.body) as PullStateJson;
    } catch {
      throw new ForgeWriteError(
        "failed",
        "refused",
        "GitHub did not return a readable pull request; no description was sent.",
      );
    }
    if (
      pull?.state !== "open" ||
      pull.head?.sha !== change.headSha ||
      (pull.body ?? "") !== (change.body ?? "") ||
      (title !== undefined && pull.title !== change.title)
    )
      throw new ForgeWriteError(
        "failed",
        "refused",
        "The pull request changed after it was read, so its description was not replaced. Read it again before updating.",
      );
    const answer = await this.apiCall(
      "PATCH",
      path,
      JSON.stringify(title === undefined ? { body } : { title, body }),
    );
    if (answer.status !== 200)
      throw changeWriteError(answer.status, "replacing the description", answer.body);
  }

  changeFor(branch: string, which?: WhichChange): Promise<ForgeChange | null> {
    const number = which && "number" in which ? which.number : undefined;
    const read = () => this.readChangeFor(branch, which);
    return this.unlessKept(number, ["change", branch], read, keepsChange);
  }

  private async readChangeFor(branch: string, which?: WhichChange): Promise<ForgeChange | null> {
    const head = encodeURIComponent(
      `${this.location.source?.fullName.split("/")[0] ?? this.owner()}:${branch}`,
    );
    const onto = which && "base" in which ? `&base=${encodeURIComponent(which.base)}` : "";
    // A known number is looked for among all of the branch's open ones, one for each base.
    const length = which && "number" in which ? 100 : 1;
    const pulls = (await this.request(
      "GET",
      `${this.repoPath()}/pulls?head=${head}${onto}&state=open&per_page=${length}`,
    )) as PullJson[];
    const pull = whichOf(
      this.location.source
        ? pulls.filter((item) => item.head.repo?.full_name === this.location.source?.fullName)
        : pulls,
      which,
      (item) => ({ number: item.number, base: item.base?.ref }),
    );
    return pull ? changeOf(pull, branch) : null;
  }

  /**
   * The Git database read answers only an exact full id: the commit reads
   * `checks` uses resolve a longer id to the commit its first 40 characters
   * name (INF-1184). GitHub answers 404 for a repository the sign-in cannot
   * see as well, so a 404 means no such commit only once the repository reads.
   */
  async holdsCommit(sha: string): Promise<boolean> {
    if (!isFullCommitId(sha)) return false;
    const path = `${this.repoPath()}/git/commits/${encodeURIComponent(sha)}`;
    try {
      const commit = (await this.request("GET", path)) as { sha?: string } | null;
      return commit?.sha === sha;
    } catch (caught) {
      if (!(caught instanceof ForgeError && caught.failure === "not-found")) throw caught;
    }
    await this.request("GET", this.repoPath());
    return false;
  }

  /** GitHub's own list of the branches whose head is `sha`, which it answers whole. */
  async branchesAt(sha: string): Promise<string[]> {
    const listed = await this.request(
      "GET",
      `${this.repoPath()}/commits/${encodeURIComponent(sha)}/branches-where-head`,
    );
    if (!Array.isArray(listed)) {
      throw new ForgeError(
        "transient",
        `${this.place}'s list of the branches at ${sha} could not be read.`,
      );
    }
    return (listed as { name?: unknown }[]).flatMap((branch) =>
      typeof branch?.name === "string" ? [branch.name] : [],
    );
  }

  /**
   * Every page of a list GitHub answers 100 at a time, with its
   * `total_count`: read until the count is reached or a page comes back
   * short. `complete` is false when the count says more remain past the
   * last page the app reads.
   */
  private async pages<T>(
    path: string,
    itemsOf: (page: unknown) => T[],
  ): Promise<{ items: T[]; complete: boolean }> {
    const items: T[] = [];
    for (let page = 1; page <= MAX_CHECK_PAGES; page++) {
      const answer = await this.request("GET", `${path}?per_page=100&page=${page}`);
      const listed = itemsOf(answer);
      items.push(...listed);
      const total = (answer as { total_count?: number } | null)?.total_count;
      if (listed.length < 100 || (total !== undefined && items.length >= total)) {
        return { items, complete: true };
      }
    }
    return { items, complete: false };
  }

  putIn(change: ForgeChange, headSha: string, way: MergeWay | undefined): Promise<MergeAnswer> {
    return this.merges.putIn(change, headSha, way);
  }

  mergeTaskFailed(number: number, task: string): Promise<string | null | undefined> {
    return this.merges.mergeTaskFailed(number, task);
  }

  /** GitHub's own reading of its merge queue (`isInMergeQueue`), which its REST pull request does not carry. */
  async inHostQueue(number: number): Promise<boolean> {
    const answer = (await this.request(
      "POST",
      "",
      {
        query:
          "query Queued($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { isInMergeQueue } } }",
        variables: { owner: this.owner(), name: this.location.name as string, number },
      },
      API_VERSION,
      undefined,
      githubGraphqlUrl(this.base),
    )) as {
      errors?: unknown[];
      data?: { repository?: { pullRequest?: { isInMergeQueue?: boolean } | null } | null };
    } | null;
    const queued = answer?.data?.repository?.pullRequest?.isInMergeQueue;
    if (answer?.errors?.length || typeof queued !== "boolean")
      throw new ForgeError(
        "transient",
        `${this.place} did not say whether #${number} is in its merge queue`,
      );
    return queued;
  }

  /** The pull request's review fact and who approved it (`./reviews.ts`). */
  private review(number: number): Promise<ReviewReading> {
    const variables = { owner: this.owner(), name: this.location.name as string, number };
    const url = githubGraphqlUrl(this.base);
    const body = { query: REVIEW_QUERY, variables };
    const ask = () => this.request("POST", "", body, API_VERSION, undefined, url);
    return readReview(ask, this.place, number);
  }

  async markReady(change: ForgeChange, beforeSend: () => void): Promise<ForgeChange> {
    const pull = (await this.request(
      "GET",
      `${this.repoPath()}/pulls/${change.number}`,
    )) as PullStateJson;
    if (
      pull.head.sha !== change.headSha ||
      pull.head.ref !== change.branch ||
      pull.state !== "open"
    )
      throw new ForgeError(
        "refused",
        "The prerequisite pull request changed; review its current version first.",
      );
    if (!pull.draft) return changeOf(pull, change.branch);
    if (!pull.node_id)
      throw new ForgeError("refused", "GitHub did not identify the draft pull request.");
    let status: number | undefined;
    const answer = (await this.request(
      "POST",
      "",
      {
        query:
          "mutation Ready($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }",
        variables: { id: pull.node_id },
      },
      API_VERSION,
      beforeSend,
      githubGraphqlUrl(this.base),
      (read) => {
        status = read;
      },
    ).catch((caught: unknown) => {
      if (status !== undefined && caught instanceof ForgeError) {
        const failure = changeWriteError(status, SEND_DRAFT_OPERATION, "");
        if (failure.outcome === "failed")
          throw new ForgeWriteError("failed", caught.failure, caught.message);
      }
      throw caught;
    })) as {
      errors?: { type?: string }[];
      data?: { markPullRequestReadyForReview?: { pullRequest?: { isDraft?: boolean } } };
    };
    if (
      !answer.data?.markPullRequestReadyForReview &&
      answer.errors?.length &&
      answer.errors.every((e) => e.type === "FORBIDDEN" || e.type === "UNAUTHORIZED")
    )
      throw new ForgeWriteError(
        "failed",
        "permission",
        "GitHub refused permission to send the draft for review.",
      );
    if (
      answer.errors?.length ||
      answer.data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false
    )
      throw new ForgeError(
        "refused",
        "GitHub did not confirm the draft is ready; read its state before another request.",
      );
    return { ...changeOf(pull, change.branch), draft: false };
  }

  pull(number: number, options?: ForgePullOptions): Promise<ForgePull> {
    const call = ["pull", options?.recipients, options?.description];
    return this.unlessKept(number, call, () => this.readPull(number, options), keepsPull);
  }

  private async readPull(number: number, options?: ForgePullOptions): Promise<ForgePull> {
    const pull = (await this.request("GET", `${this.repoPath()}/pulls/${number}`)) as PullStateJson;
    const merged = pull.merged === true;
    const headRepo = pull.head.repo?.full_name;
    const readiness = readinessOf(pull);
    const open = pull.state === "open" && !merged;
    // Only a pull request GitHub holds by its rules may be held by a review;
    // one behind keeps it for when it is brought up to date. Other states
    // (clean, a conflict, still computing) cost a second read only when asked
    // for the approvals or reviewers, which GitHub lists whatever its rules hold.
    // A draft's review is read too, with who marking it ready would ask
    // (docs/forge.md, "A project whose merges need a review").
    const answered =
      open &&
      (options?.recipients ||
        options?.approvals ||
        readiness === "blocked" ||
        readiness === "behind" ||
        readiness === "draft")
        ? await this.review(number)
        : undefined;
    const read = answered?.review;
    const asks =
      read && readiness === "draft"
        ? await this.draftAsks(number, pull.base.ref, pull.user?.login, read.waitsOn ?? [])
        : undefined;
    const review = read && asks ? { ...read, asks } : read;
    return {
      number: pull.number,
      ...(options?.recipients ? { requestedReviewers: read?.waitsOn } : {}),
      url: pull.html_url,
      state: pull.state === "open" ? "open" : "closed",
      merged,
      ...(merged && pull.merge_commit_sha ? { mergedSha: pull.merge_commit_sha } : {}),
      ...(pull.updated_at ? { updatedAt: pull.updated_at } : {}),
      headSha: pull.head.sha,
      base: pull.base.ref,
      ...(pull.head.ref ? { branch: pull.head.ref } : {}),
      ...(pull.title ? { title: pull.title } : {}),
      ...(options?.description ? { description: pull.body ?? "" } : {}),
      ...(headRepo ? { headRepo } : {}),
      ...(pull.head.repo?.id !== undefined ? { headRepoId: pull.head.repo.id } : {}),
      ...withAuthor(pullAuthor(pull.user?.id, pull.user?.login)),
      readiness,
      ...(review ? { review } : {}),
      ...(options?.approvals && answered?.approvals ? { approvals: answered.approvals } : {}),
      mergeable: pull.mergeable ?? null,
      ...(pull.mergeable_state ? { mergeableState: pull.mergeable_state } : {}),
      ...(pull.maintainer_can_modify === true ? { maintainerCanModify: true } : {}),
    };
  }

  /**
   * Who GitHub would ask to review draft `number` once it is ready: the
   * reviewers already asked, then the code owners of its changed files from
   * the CODEOWNERS file on `base`. No file asks no one; a read that fails,
   * or more files than GitHub lists, is unknown.
   */
  private async draftAsks(
    number: number,
    base: string,
    author: string | undefined,
    requested: readonly PullReviewer[],
  ): Promise<PullReviewer[] | undefined> {
    try {
      let text: string | undefined;
      for (const path of CODEOWNERS_PATHS) {
        const file = (await this.request(
          "GET",
          `${this.repoPath()}/contents/${path}?ref=${encodeURIComponent(base)}`,
        ).catch((caught: unknown) => {
          if (caught instanceof ForgeError && caught.failure === "not-found") return null;
          throw caught;
        })) as { content?: string; encoding?: string } | null;
        if (file?.encoding === "base64" && typeof file.content === "string") {
          text = Buffer.from(file.content, "base64").toString("utf8");
          break;
        }
      }
      const owners = text
        ? codeOwnersFor(parseCodeOwners(text), await this.pullFiles(number), author)
        : [];
      const asks = new Map<string, PullReviewer>();
      for (const reviewer of [...requested, ...owners])
        if (!asks.has(reviewer.name.toLowerCase())) asks.set(reviewer.name.toLowerCase(), reviewer);
      return [...asks.values()];
    } catch (caught) {
      if (isSignInForgeFailure(caught)) throw caught;
      return undefined;
    }
  }

  /** The paths a pull request changes, each page of GitHub's list; past its last page, refused. */
  private async pullFiles(number: number): Promise<string[]> {
    const files: string[] = [];
    for (let page = 1; page <= MAX_PULL_FILE_PAGES; page++) {
      const listed = (await this.request(
        "GET",
        `${this.repoPath()}/pulls/${number}/files?per_page=100&page=${page}`,
      )) as { filename?: string; previous_filename?: string }[];
      for (const file of listed) {
        if (file.filename) files.push(file.filename);
        if (file.previous_filename) files.push(file.previous_filename);
      }
      if (listed.length < 100) return files;
    }
    throw new ForgeError("refused", `${this.place} lists more files for #${number} than it reads.`);
  }

  /** The signed-in account's name, read once for this forge. */
  private viewer: Promise<string> | undefined;

  async pullComments(number: number, since?: string): Promise<ForgePullComment[]> {
    const viewer = await this.viewerLogin();
    return readPullComments(
      (path) => this.request("GET", path),
      this.repoPath(),
      number,
      viewer,
      since,
    );
  }

  async ownComments(number: number, marker: string): Promise<ForgeComment[]> {
    const viewer = await this.viewerLogin();
    // With no account to match, every comment would read as someone else's and be written again.
    if (!viewer)
      throw new ForgeError("transient", `${this.place} did not say which account is signed in.`);
    return readOwnComments(
      (path) => this.request("GET", path),
      this.repoPath(),
      number,
      viewer,
      marker,
    );
  }

  async writeComment(number: number, body: string, id?: number): Promise<void> {
    await (id === undefined
      ? this.request("POST", `${this.repoPath()}/issues/${number}/comments`, { body })
      : this.request("PATCH", `${this.repoPath()}/issues/comments/${id}`, { body }));
  }

  async deleteComment(_number: number, id: number): Promise<void> {
    try {
      await this.request("DELETE", `${this.repoPath()}/issues/comments/${id}`);
    } catch (caught) {
      if (!(caught instanceof ForgeError && caught.failure === "not-found")) throw caught;
    }
  }

  private viewerLogin(): Promise<string> {
    this.viewer ??= (this.request("GET", "/user") as Promise<{ login?: string } | null>).then(
      (user) => user?.login ?? "",
    );
    return this.viewer.catch((caught: unknown) => {
      this.viewer = undefined;
      throw caught;
    });
  }

  commitFiles(sha: string): Promise<string[]> {
    return readCommitFiles((path) => this.request("GET", path), this.repoPath(), sha);
  }

  branchRules(branch: string): Promise<ForgeRuleset[]> {
    return this.mergeRules.branchRules(branch);
  }

  reviewRequired(branch: string): Promise<boolean> {
    return this.mergeRules.reviewRequired(branch);
  }

  putInSkippingRules(change: ForgeChange, headSha: string): Promise<ForgeSkipMerge> {
    return this.merges.putInSkippingRules(change, headSha);
  }

  async close(change: ForgeChange): Promise<void> {
    await this.request("PATCH", `${this.repoPath()}/pulls/${numbered(change)}`, {
      state: "closed",
    });
  }

  mergeWays(): Promise<MergeWays> {
    return this.mergeRules.mergeWays();
  }

  checksReadRecord(): Promise<boolean> {
    return checksReadRecord(
      `${this.host ?? GITHUB_COM}${this.repoPath()}`,
      this.repoPath(),
      (path) => this.request("GET", path),
    );
  }

  async teamQueueLeftovers(): Promise<TeamQueueLeftovers> {
    const branch = await this.defaultBranch();
    return readTeamQueueLeftovers(this.repoPath(), branch, (path) => this.request("GET", path));
  }

  async deleteBranch(branch: string): Promise<void> {
    const answer = await this.apiCall(
      "DELETE",
      `${this.repoPath()}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
    );
    // 422 is GitHub's answer for a reference that does not exist.
    if (answer.status !== 204 && answer.status !== 404 && answer.status !== 422)
      throw changeWriteError(answer.status, "deleting the batch branch", answer.body);
  }

  async closeWithNote(change: ForgeChange, note: string): Promise<void> {
    await this.request("POST", `${this.repoPath()}/issues/${numbered(change)}/comments`, {
      body: note,
    });
    await this.close(change);
  }

  async approveChange(number: number, head: string): Promise<void> {
    await this.request("POST", `${this.repoPath()}/pulls/${number}/reviews`, {
      commit_id: head,
      event: "APPROVE",
    });
  }

  label(change: ForgeChange): string {
    return labelOf(change);
  }

  url(change: ForgeChange): string | null {
    return change.url;
  }

  async branchPage(branch: string, into?: string): Promise<string | null> {
    const { owner, name, source } = this.location;
    // A contributor's fork names no branch of its own project here.
    if (source || !owner || !name) return null;
    return branchComparePage({
      kind: "github",
      host: this.location.host ?? GITHUB_COM,
      owner,
      name,
      base: into ?? (await this.defaultBranch()),
      branch,
    });
  }

  private owner(): string {
    if (!this.location.owner || !this.location.name) {
      throw new ForgeError("not-found", "the project's address on GitHub names no owner and name");
    }
    return this.location.owner;
  }

  /** The task's project as the gateway's policy reads it; null for the account-level reads. */
  private apiProject(): ApiProject | null {
    return this.location.owner && this.location.name
      ? { owner: this.location.owner, name: this.location.name }
      : null;
  }

  private repoPath(): string {
    const owner = this.owner();
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(this.location.name as string)}`;
  }

  /** The gateway's raw call: every status answers, redirects are never followed, the body is bounded. */
  private async apiCall(method: string, path: string, body?: string): Promise<ForgeApiResponse> {
    const token = await this.options.token();
    if (!token) {
      throw new ForgeError("sign-in", notSignedInText(this.place, this.host ?? GITHUB_COM));
    }
    let response: Response;
    try {
      response = await fetchWithin(
        this.fetcher,
        REQUEST_TIMEOUT_MS,
        this.place,
        `${this.base}${path}`,
        {
          method,
          redirect: "manual",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": API_VERSION,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body }),
          ...requestAbort(),
        },
      );
      return await this.readAnswer(response);
    } catch (caught) {
      // A lost body is the same transport failure as lost headers. Definite
      // refusals, including an oversized answer used for paging, keep their type.
      if (caught instanceof ForgeError) throw caught;
      const message = caught instanceof Error ? caught.message : String(caught);
      throw new ForgeError("transient", `could not reach ${this.place}: ${message}`);
    }
  }

  /** Every status answers. A redirect is refused, and the answer stays within the JSON cap. */
  private async readAnswer(response: Response): Promise<ForgeApiResponse> {
    if (response.status === 401) this.options.onSignInRejected?.();
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const moved = this.movedPath(response.headers.get("location"));
      if (moved)
        throw new ForgeMovedError(
          "GitHub answered with a redirect, which the gateway does not follow.",
          moved,
        );
      throw new ForgeError(
        "refused",
        "GitHub answered with a redirect, which the gateway does not follow.",
      );
    }
    const answerOf = answerOfResponse(response);
    return answerOf(new TextDecoder().decode(await gatewayAnswerBytes(response, answerOf)));
  }

  /**
   * Where a redirect points, relative to the API, when it names a repository
   * by its number on this same API: how GitHub answers the address of a
   * repository that moved. Any other redirect is undefined.
   */
  private movedPath(location: string | null): string | undefined {
    if (!location) return undefined;
    const base = new URL(this.base);
    let url: URL;
    try {
      url = new URL(location, `${this.base}/`);
    } catch {
      return undefined;
    }
    const prefix = base.pathname.replace(/\/+$/, "");
    if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/repositories/`))
      return undefined;
    const path = `${url.pathname.slice(prefix.length)}${url.search}`;
    return /^\/repositories\/\d+(\/|$|\?)/.test(path) ? path : undefined;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    version = API_VERSION,
    beforeSend?: () => void,
    url = `${this.base}${path}`,
    observedStatus?: (status: number, headers: Headers) => void,
  ): Promise<unknown> {
    const token = await this.options.token();
    if (!token) {
      throw new ForgeError("sign-in", notSignedInText(this.place, this.host ?? GITHUB_COM));
    }
    beforeSend?.();
    let response: Response;
    try {
      response = await fetchWithin(this.fetcher, REQUEST_TIMEOUT_MS, this.place, url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": version,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...requestAbort(),
      });
    } catch (caught) {
      throw unansweredFailureOf(caught, this.place);
    } finally {
      this.runCalls.wrote(method, path);
    }
    observedStatus?.(response.status, response.headers);
    const text = await response.text();
    if (response.status === 401) this.options.onSignInRejected?.();
    if (!response.ok) throw failureOf(response, method, path, text);
    return text ? (JSON.parse(text) as unknown) : null;
  }
}
