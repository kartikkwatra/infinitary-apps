import { resolve } from "node:path";
import { contributionOriginMatches } from "@shared/contributions";
import { forgeOf } from "@shared/forge";
import * as m from "@shared/i18n/messages.generated";
import { defaultBranchName, isAncestor, resolveCommit } from "./changeReading";
import { forgeAuthRequired } from "./forgeAuth";
import { git, gitFailure, REMOTE_TIMEOUT_MS } from "./git";
import { ProjectFilesHeads } from "./projectFilesHeads";
import type { WorkspaceServiceOptions } from "./workspaceService";

/**
 * The commit a task's branch starts at (captain's board answer, 2026-09-23:
 * "fetch the default branch at dispatch"): the repository's default branch,
 * refreshed from `origin` first. `fetch` says whether that refresh ran and
 * worked; a failed one never fails the dispatch - the task starts from what
 * this machine last saw. A repository without `origin` starts from its own
 * checked-out commit, as before.
 */
export type DispatchBase = {
  sha: string;
  /** What the commit was read from: `origin/main`, `main`, or `HEAD`. */
  ref: string;
  fetch: "fetched" | "failed" | "none";
  fetchError?: string;
};

export type DispatchBaseOptions = {
  fetch?: boolean;
  /** The branch to start from, in place of the project's working branch. */
  named?: string;
  /** Read the host default even when a working branch is set, as project files are. */
  hostDefault?: boolean;
};

/** A fetch overtaken by another fetch of the same ref runs again, this many times in all. */
const FETCH_ATTEMPTS = 3;

/**
 * Where work starts in a project's repository: the commit a new task's
 * branch is made at, the one its `.infinitary` files are read at, and the
 * fetches that bring either up to date, which take turns per repository.
 */
export class StartBases {
  /** One fetch from `origin` at a time per repository (`fetchDefaultBranch`). */
  private readonly fetchQueues = new Map<string, Promise<unknown>>();
  private readonly projectHeads = new ProjectFilesHeads((repoDir, fetch) =>
    this.dispatchBase(repoDir, "origin", { fetch, hostDefault: true }),
  );

  /** Each project's tracked file names at the commit last read (`projectFileNames`). */
  private readonly fileNames = new Map<string, { sha: string; names: Promise<string[]> }>();

  constructor(
    private readonly options: Pick<
      WorkspaceServiceOptions,
      "workingBranch" | "fetchTimeoutMs" | "knownHosts"
    >,
  ) {}

  /**
   * A dispatch base at a named ref of the repository (INF-799 `branch_from`):
   * another task's branch or the kept ref its work was saved on. Throws in
   * words when the ref names no commit here.
   */
  async baseAt(repo: string, ref: string): Promise<DispatchBase> {
    const sha = await resolveCommit(repo, ref);
    if (!sha)
      throw new Error(`${ref} names no commit in this project, so there is nothing to start from.`);
    return { sha, ref, fetch: "none" };
  }

  /**
   * A dispatch base at an earlier part's approved version (docs/task-graph.md,
   * "A part that starts at approval"): the commit when this project already
   * holds it, else fetched from its pushed branch where the project lives.
   * Throws in words when neither has it.
   */
  async approvedBaseAt(
    repo: string,
    head: string,
    branch: string,
    remoteName = "origin",
  ): Promise<DispatchBase> {
    if (!(await resolveCommit(repo, head)))
      await git(repo, ["fetch", "--quiet", "--no-tags", remoteName, `refs/heads/${branch}`], {
        timeoutMs: this.options.fetchTimeoutMs ?? REMOTE_TIMEOUT_MS,
        env: { GIT_TERMINAL_PROMPT: "0" },
      }).catch(() => {});
    if (!(await resolveCommit(repo, head)))
      throw new Error(
        `The approved version ${head} of ${branch} is not in this project and could not be fetched, so there is nothing to start from.`,
      );
    return { sha: head, ref: branch, fetch: "none" };
  }

  /**
   * The commit a project's own `.infinitary` files are read at: the host's
   * default branch even while a working branch is set (docs/forge.md, "The
   * working branch").
   */
  projectFilesHead(repoDir: string, fetch: boolean): Promise<string> {
    return this.projectHeads.head(repoDir, fetch);
  }

  /**
   * The names of the files a project tracks where its work starts, from its
   * own copy with nothing fetched, none for a repository with no commit yet.
   * The same array answers until that commit moves.
   */
  async projectFileNames(repoDir: string): Promise<readonly string[]> {
    let sha: string;
    try {
      sha = this.options.workingBranch?.(repoDir)?.trim()
        ? (await this.dispatchBase(repoDir, "origin", { fetch: false })).sha
        : await this.projectFilesHead(repoDir, false);
    } catch (caught) {
      if ((await git(repoDir, ["rev-list", "--all", "--max-count=1"])) === "") return [];
      throw caught;
    }
    const kept = this.fileNames.get(repoDir);
    if (kept?.sha === sha) return kept.names;
    const names = git(repoDir, ["ls-tree", "-r", "-z", "--name-only", sha], { trim: false }).then(
      (listing) => listing.split("\0").filter(Boolean),
    );
    this.fileNames.set(repoDir, { sha, names });
    names.catch(() => this.fileNames.delete(repoDir));
    return names;
  }

  /**
   * Where a new task starts (captain's board answer, 2026-09-23: "fetch the
   * default branch at dispatch"). The branch is the working branch when one
   * is set, otherwise the host default. With an `origin`, it is fetched -
   * bounded, never prompting - and the base is whichever of the local branch
   * and `origin/<branch>` is further ahead, `origin` when they diverged. A
   * failed fetch of a branch already seen uses that last commit and says so.
   * A missing working branch refuses the start. Without an `origin` and
   * without a working branch, the base is the local default branch.
   */
  async dispatchBase(
    repo: string,
    remoteName = "origin",
    { fetch: fetchFirst = true, named, hostDefault = false }: DispatchBaseOptions = {},
  ): Promise<DispatchBase> {
    const configured =
      named?.trim() ||
      (hostDefault ? undefined : this.options.workingBranch?.(repo)?.trim()) ||
      undefined;
    const remotes = await git(repo, ["remote"]).catch(() => "");
    if (!remotes.split("\n").some((remote) => remote.trim() === remoteName)) {
      const name = configured ?? (await defaultBranchName(repo));
      const sha = await resolveCommit(repo, `refs/heads/${name}`);
      if (sha) return { sha, ref: name, fetch: "none" };
      if (configured) throw new Error(m.projectsWorkingBranchMissing({ branch: configured }));
      return {
        sha: await git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]),
        ref: "HEAD",
        fetch: "none",
      };
    }
    const origin = await git(repo, ["remote", "get-url", remoteName]).catch(() => "");
    const name = configured ?? (await defaultBranchName(repo));
    let fetch: DispatchBase["fetch"] = fetchFirst ? "fetched" : "none";
    let fetchError: string | undefined;
    try {
      if (fetchFirst) await this.fetchDefaultBranch(repo, name, remoteName);
    } catch (caught) {
      const authRequired = forgeAuthRequired(origin, caught, this.options.knownHosts?.() ?? []);
      if (authRequired) throw authRequired;
      fetch = "failed";
      fetchError = gitFailure(caught);
    }
    const local = await resolveCommit(repo, `refs/heads/${name}`);
    const remote = await resolveCommit(repo, `refs/remotes/${remoteName}/${name}`);
    const failure = fetchError ? { fetchError } : {};
    // The local branch wins only when it is strictly ahead of origin's.
    const pushOrigin = await git(repo, ["config", "--get", `remote.${remoteName}.pushurl`]).catch(
      () => "",
    );
    const where = forgeOf(origin, this.options.knownHosts?.() ?? []);
    const samePush =
      !pushOrigin ||
      pushOrigin === origin ||
      Boolean(
        where.host &&
          where.owner &&
          where.name &&
          contributionOriginMatches(
            { origin, fullName: `${where.owner}/${where.name}` },
            pushOrigin,
            where.kind,
          ),
      );
    const localAhead =
      samePush &&
      local !== null &&
      remote !== null &&
      local !== remote &&
      (await isAncestor(repo, remote, local));
    if (remote && !localAhead)
      return { sha: remote, ref: `${remoteName}/${name}`, fetch, ...failure };
    if (local) return { sha: local, ref: name, fetch, ...failure };
    if (configured) throw new Error(m.projectsWorkingBranchMissing({ branch: configured }));
    return {
      sha: await git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]),
      ref: "HEAD",
      fetch,
      ...failure,
    };
  }

  /**
   * Fetches `origin`'s `branch` into `refs/remotes/origin/<branch>`. Git
   * reads that ref before it downloads and refuses to move it when another
   * fetch moved it meanwhile, so a dispatch a merge starts would fail that
   * merge's refresh. The app's own fetches of one repository therefore run
   * one at a time, and a fetch that lost to one outside the app - a
   * crewmate's own `git fetch` in its worktree, which shares these refs -
   * runs again, up to `FETCH_ATTEMPTS` in all. A failure that left the ref
   * where it was is the fetch's own and throws at once.
   */
  async fetchDefaultBranch(repo: string, branch: string, remoteName = "origin"): Promise<void> {
    await this.oneFetchAtATime(repo, () => this.fetchDefaultBranchOnce(repo, branch, remoteName));
  }

  /**
   * Runs `fetch` after every earlier fetch of the same repository settles,
   * as every fetch the app makes there must (`fetchDefaultBranch`).
   */
  async oneFetchAtATime(repo: string, fetch: () => Promise<unknown>): Promise<void> {
    const key = resolve(repo);
    const run = (this.fetchQueues.get(key) ?? Promise.resolve()).catch(() => {}).then(fetch);
    this.fetchQueues.set(key, run);
    try {
      await run;
    } finally {
      if (this.fetchQueues.get(key) === run) this.fetchQueues.delete(key);
    }
  }

  private async fetchDefaultBranchOnce(
    repo: string,
    branch: string,
    remoteName: string,
  ): Promise<void> {
    const tracking = `refs/remotes/${remoteName}/${branch}`;
    for (let attempt = 1; ; attempt++) {
      const before = await resolveCommit(repo, tracking);
      try {
        await git(
          repo,
          ["fetch", "--quiet", "--no-tags", remoteName, `+refs/heads/${branch}:${tracking}`],
          {
            timeoutMs: this.options.fetchTimeoutMs ?? REMOTE_TIMEOUT_MS,
            env: { GIT_TERMINAL_PROMPT: "0" },
          },
        );
        return;
      } catch (caught) {
        const moved = (await resolveCommit(repo, tracking)) !== before;
        if (!moved || attempt >= FETCH_ATTEMPTS) throw caught;
      }
    }
  }
}
