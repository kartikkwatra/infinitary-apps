import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { LoadRun, LoadSnapshot } from "@shared/load";
import { PROJECT_GITHUB_RUNS_PATH } from "@shared/projectFiles";
import { z } from "zod";
import {
  type ForgeWorkflowDispatch,
  type ForgeWorkflows,
  WORKFLOW_ARTIFACT_MAX_BYTES,
} from "../forge/workflows";
import { zipFile } from "../forge/zipFile";
import { zipEntries } from "../forge/zipParts";
import { git } from "../workspace/git";
import { expectedFurtherWaitMinutes, type GithubRunFacts } from "./githubRunChoice";
import {
  listedGithubRuns,
  listedLines,
  RUN_BRANCH_PREFIX,
  snapshotCommit,
  testWorkflow,
} from "./githubRunCopy";

/**
 * Sends a listed test run still waiting in this computer's line to GitHub
 * when the decision model says it would finish sooner there, and hands the
 * result back to the run's own wrapper (docs/heavy-runs.md, "Running on
 * GitHub"). The run keeps its place until GitHub's machine starts, and the
 * line's own admission wins any tie. Sole writer of `github-runs.json`.
 */

/** How long a run waits here before it is asked about, and between asks. */
export const GITHUB_ASK_AFTER_MS = 2 * 60_000;
export const GITHUB_MINUTES_A_MONTH = 1500;
export const GITHUB_POLL_MS = 10_000;
/** A run GitHub took whose reads have all failed this long goes back to its place. */
export const GITHUB_GIVE_UP_MS = 5 * 60_000;
/** A job GitHub should have stopped at its time limit this long ago will not finish. */
const OVERDUE_GRACE_MS = 15 * 60_000;
/** A dispatched run GitHub never lists by then will not start. */
const NEVER_LISTED_MS = 10 * 60_000;
/** A result nobody collected, or a run nobody asked for again, is dropped after GitHub's own day. */
const RECORD_KEPT_MS = 24 * 60 * 60_000;
const DURATIONS_KEPT = 10;

export type GithubRepo = {
  /** `owner/name`. */
  fullName: string;
  repoId: string;
  forge: {
    workflows: ForgeWorkflows & ForgeWorkflowDispatch;
    findProject: (fullName: string) => Promise<{ private: boolean } | null>;
    defaultBranch: () => Promise<string>;
    branchHead: (branch: string) => Promise<string>;
    deleteBranch: (branch: string) => Promise<void>;
  };
};

const recordSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  repoId: z.string(),
  repo: z.string(),
  name: z.string(),
  tree: z.string(),
  branch: z.string(),
  dispatchedAt: z.number(),
  timeoutMinutes: z.number(),
  /**
   * `dispatched` waits for GitHub's machine while the run keeps its place;
   * `running` took the run over; `done` holds a result to hand back;
   * `cancelling` waits for GitHub to stop a run nobody needs.
   */
  phase: z.enum(["dispatched", "running", "done", "cancelling"]),
  holdId: z.string().optional(),
  runId: z.number().optional(),
  exitCode: z.number().int().optional(),
  folder: z.string().optional(),
});
type GithubRunRecord = z.infer<typeof recordSchema>;

const stateSchema = z.object({
  /** Billed minutes by UTC month, `2027-01`. */
  minutes: z.record(z.string(), z.number()),
  /** Recent minutes per run, keyed `owner/name#run`. */
  usual: z.record(z.string(), z.object({ here: z.array(z.number()), github: z.array(z.number()) })),
  runs: z.array(recordSchema),
});
type State = z.infer<typeof stateSchema>;

/** What a handed-over run's claim answers. */
export type GithubRunAnswer =
  | { state: "github" }
  | { state: "github-done"; code: number; folder: string };

/** What a claim's answer gains from GitHub; `github` says why a run waits here again. */
export type GithubClaim = Partial<
  (GithubRunAnswer & { githubMinutes: number }) | { github: string }
>;

/** One task's reach of the runs GitHub may take. */
export type TaskGithubRuns = {
  listed: (cwd: string) => Promise<string>;
  claimed: (
    run: { id?: string; state: string },
    name: string | undefined,
    cwd: string,
    pid: number,
  ) => Promise<GithubClaim>;
  /**
   * Whether this wrapper's run is on GitHub. Its claim is then answered at once:
   * kept, a result or a hand-over between two claims would reach it only when
   * the line's hold ran out.
   */
  away: (pid: number) => boolean;
};

type Candidate = {
  taskId: string;
  name: string;
  cwd: string;
  askedAt?: number;
  /** GitHub could not finish it, so it stays here. */
  refused?: string;
  /** Why the latest look could not send it; a later look may. */
  why?: string;
  runningSince?: number;
  repo?: string;
};

export type GithubRunsOptions = {
  stateFile: string;
  line: {
    snapshot: () => LoadSnapshot;
    handOver: (holdId: string) => boolean;
    githubDone: (holdId: string) => void;
    takeBack: (holdId: string) => void;
  };
  /** The task's project on GitHub with a sign-in, or none. */
  repo: (taskId: string) => GithubRepo | undefined;
  /** The project's repository by its id, for a run whose task has closed. */
  repoById: (repoId: string) => GithubRepo | undefined;
  /** Whether the decision model says GitHub; false for any other answer or a failure. */
  decide: (taskId: string, facts: GithubRunFacts) => Promise<boolean>;
  journal: () => string | Promise<string>;
  /** Where a task's results are unpacked; removed with the task's temporary folder. */
  resultsDir: (taskId: string, id: string) => string;
  push?: (top: string, commit: string, branch: string) => Promise<void>;
  wallNow?: () => number;
  warn?: (words: string) => void;
};

async function pushRunBranch(top: string, commit: string, branch: string): Promise<void> {
  await git(top, ["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`], {
    timeoutMs: 5 * 60_000,
  });
}

const month = (at: number) => new Date(at).toISOString().slice(0, 7);
const median = (values: readonly number[]) =>
  values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : undefined;

export class GithubRuns {
  private readonly candidates = new Map<string, Candidate>();
  /** The hold each wrapper process last claimed (`away`). */
  private readonly claimants = new Map<number, string>();
  private state: State = { minutes: {}, usual: {}, runs: [] };
  private readonly ready: Promise<void>;
  /** Writes run one at a time, each of the state as it was when asked for. */
  private writing: Promise<unknown> = Promise.resolve();
  private ticking: Promise<void> | undefined;
  /** When each record's passes began failing, by record id. */
  private readonly failingSince = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: GithubRunsOptions) {
    this.ready = this.load().then((saved) => {
      // A restart ended every wrapper: a run is picked up again by its next claim.
      this.state = { ...saved, runs: saved.runs.map(({ holdId: _holdId, ...record }) => record) };
    });
  }

  private async load(): Promise<State> {
    try {
      return stateSchema.parse(JSON.parse(await readFile(this.options.stateFile, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        // i18n-exempt: a log line
        this.warn(`the saved GitHub runs could not be read: ${(error as Error).message}`);
      return { minutes: {}, usual: {}, runs: [] };
    }
  }

  /** Whether the state reached disk. */
  private save(): Promise<boolean> {
    const text = JSON.stringify(this.state);
    const written = this.writing.then(async () => {
      await mkdir(dirname(this.options.stateFile), { recursive: true, mode: 0o700 });
      const temporary = `${this.options.stateFile}.new`;
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, this.options.stateFile);
      return true;
    });
    const settled = written.catch((error) => {
      // i18n-exempt: a log line
      this.warn(`the GitHub runs could not be saved: ${(error as Error).message}`);
      return false;
    });
    this.writing = settled;
    return settled;
  }

  private warn(words: string): void {
    (this.options.warn ?? ((text) => console.warn(text)))(`[github-runs] ${words}`);
  }

  private now(): number {
    return (this.options.wallNow ?? Date.now)();
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), GITHUB_POLL_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  forTask(taskId: string): TaskGithubRuns {
    return {
      listed: (cwd) => this.listed(taskId, cwd),
      away: (pid) => {
        const id = this.claimants.get(pid);
        if (!id) return false;
        const run = this.options.line.snapshot().runs.find((one) => one.id === id);
        if (!run) this.claimants.delete(pid);
        return run?.onGithub !== undefined;
      },
      claimed: async (run, name, cwd, pid) => {
        if (!run.id || run.state !== "waiting") return {};
        this.claimants.set(pid, run.id);
        await this.ready;
        if (name) await this.note(taskId, run.id, name, cwd);
        // Read again: picking up an earlier GitHub run hands the run over here.
        const onGithub = this.options.line
          .snapshot()
          .runs.find((one) => one.id === run.id)?.onGithub;
        if (onGithub)
          return { ...this.answer(run.id), githubMinutes: Math.floor(onGithub.sinceMs / 60_000) };
        const candidate = this.candidates.get(run.id);
        const why = candidate?.refused ?? candidate?.why;
        // i18n-exempt: a line the crewmate's shell reads, served to a model in English
        return why ? { github: `not used for this run, which waits here: ${why}` } : {};
      },
    };
  }

  /** The wrapper's lines for the runs its working copy lists; empty when none may go. */
  private async listed(taskId: string, cwd: string): Promise<string> {
    if (!this.options.repo(taskId)) return "";
    const listed = await listedGithubRuns(cwd);
    return listed ? listedLines(listed) : "";
  }

  /** A claim named a listed run: remember it, and pick up its earlier GitHub run. */
  private async note(taskId: string, holdId: string, name: string, cwd: string): Promise<void> {
    if (this.candidates.has(holdId)) return;
    const candidate: Candidate = { taskId, name, cwd };
    this.candidates.set(holdId, candidate);
    const orphans = this.state.runs.filter(
      (record) => !record.holdId && record.taskId === taskId && record.name === name,
    );
    if (orphans.length === 0) return;
    // Not asked about while the earlier run is matched, or a pass between would dispatch another.
    candidate.askedAt = this.now();
    const listed = await listedGithubRuns(cwd);
    const copy =
      listed && (await snapshotCommit(listed.top, listed.sources).catch(() => undefined));
    for (const record of orphans) {
      if (record.phase === "cancelling") continue;
      if (!copy || "outside" in copy || record.tree !== copy.tree) {
        record.phase = "cancelling";
        continue;
      }
      record.holdId = holdId;
      if (record.phase !== "dispatched") this.options.line.handOver(holdId);
      if (record.phase === "done") this.options.line.githubDone(holdId);
    }
    this.save();
  }

  /** What the claim of a run the line shows as on GitHub answers. */
  private answer(holdId: string): GithubRunAnswer {
    const record = this.state.runs.find((record) => record.holdId === holdId);
    if (record?.phase !== "done" || record.exitCode === undefined || !record.folder)
      return { state: "github" };
    return { state: "github-done", code: record.exitCode, folder: record.folder };
  }

  /** One pass over waiting candidates and open GitHub runs; passes never overlap. */
  tick(): Promise<void> {
    this.ticking ??= this.pass()
      .catch((error) => this.warn((error as Error).message))
      .finally(() => {
        this.ticking = undefined;
      });
    return this.ticking;
  }

  private async pass(): Promise<void> {
    await this.ready;
    const runs = new Map(this.options.line.snapshot().runs.map((run) => [run.id, run]));
    this.follow(runs);
    for (const record of [...this.state.runs]) {
      try {
        await this.advance(record);
        this.failingSince.delete(record.id);
      } catch (error) {
        const { message } = error as Error;
        this.warn(`${record.repo} ${record.name}: ${message}`);
        const since = this.failingSince.get(record.id) ?? this.now();
        this.failingSince.set(record.id, since);
        if (this.now() - since >= GITHUB_GIVE_UP_MS)
          // i18n-exempt: served to the crewmate by the load command
          this.takeHome(record, `its result could not be read from GitHub (${message})`);
      }
    }
    for (const [holdId, candidate] of this.candidates) {
      const run = runs.get(holdId);
      if (run) await this.consider(holdId, candidate, run);
    }
    await this.writing;
  }

  /** What became of each candidate and record's run in the line. */
  private follow(runs: Map<string, LoadRun>): void {
    for (const [holdId, candidate] of this.candidates) {
      const run = runs.get(holdId);
      if (run?.state === "running") candidate.runningSince ??= this.now() - (run.runningMs ?? 0);
      if (run) continue;
      if (candidate.runningSince !== undefined && candidate.repo)
        this.remember(candidate.repo, candidate.name, "here", this.now() - candidate.runningSince);
      this.candidates.delete(holdId);
    }
    for (const record of [...this.state.runs]) {
      if (!record.holdId) continue;
      const run = runs.get(record.holdId);
      // The line started it first, or its run was cancelled or ended: GitHub's copy goes.
      if (run && run.state === "waiting") continue;
      if (record.phase === "done") this.drop(record);
      else if (record.phase !== "cancelling") {
        record.phase = "cancelling";
        delete record.holdId;
        this.save();
      }
    }
  }

  /**
   * A run GitHub took waits here again. Its record stays, so GitHub's run is
   * still cancelled and its branch deleted once GitHub answers.
   */
  private takeHome(record: GithubRunRecord, why: string): void {
    if (record.phase !== "running" || !record.holdId) return;
    const candidate = this.candidates.get(record.holdId);
    if (candidate) candidate.refused = why;
    this.options.line.takeBack(record.holdId);
    record.phase = "cancelling";
    delete record.holdId;
    this.save();
  }

  private drop(record: GithubRunRecord): void {
    this.failingSince.delete(record.id);
    this.state.runs = this.state.runs.filter((other) => other !== record);
    this.save();
  }

  private remember(repo: string, name: string, where: "here" | "github", ms: number): void {
    const key = `${repo}#${name}`;
    const usual = this.state.usual[key] ?? { here: [], github: [] };
    usual[where] = [...usual[where], ms / 60_000].slice(-DURATIONS_KEPT);
    this.state.usual[key] = usual;
    this.save();
  }

  private minutesLeft(): number {
    const open = this.state.runs.filter((record) => record.phase !== "done");
    return (
      GITHUB_MINUTES_A_MONTH -
      (this.state.minutes[month(this.now())] ?? 0) -
      open.reduce((sum, record) => sum + record.timeoutMinutes, 0)
    );
  }

  private async consider(holdId: string, candidate: Candidate, run: LoadRun): Promise<void> {
    const waitedMs = run.ageMs ?? 0;
    if (
      run.state !== "waiting" ||
      run.onGithub ||
      candidate.refused ||
      waitedMs < GITHUB_ASK_AFTER_MS ||
      this.now() - (candidate.askedAt ?? Number.NEGATIVE_INFINITY) < GITHUB_ASK_AFTER_MS ||
      this.state.runs.some((record) => record.holdId === holdId)
    )
      return;
    candidate.askedAt = this.now();
    try {
      await this.send(holdId, candidate, run, waitedMs);
    } catch (error) {
      // i18n-exempt: a log line
      this.warn(`${candidate.name} stays here: ${(error as Error).message}`);
    }
  }

  private async send(
    holdId: string,
    candidate: Candidate,
    run: LoadRun,
    waitedMs: number,
  ): Promise<void> {
    const repo = this.options.repo(candidate.taskId);
    const listed = await listedGithubRuns(candidate.cwd);
    if (!repo || !listed?.runs.some((one) => one.name === candidate.name)) return;
    candidate.repo = repo.fullName;
    const copy = await snapshotCommit(listed.top, listed.sources);
    if ("outside" in copy) {
      const [first, ...more] = copy.outside;
      // i18n-exempt: served to the crewmate by the load command
      const others = more.length ? ` and ${more.length} more` : "";
      // i18n-exempt: served to the crewmate by the load command
      candidate.why = `new, uncommitted files are outside the folders ${PROJECT_GITHUB_RUNS_PATH} lists as sources (${JSON.stringify(first)}${others}); commit them or list their folder`;
      return;
    }
    candidate.why = undefined;
    const base = await repo.forge.branchHead(await repo.forge.defaultBranch());
    const known = await git(listed.top, ["cat-file", "-e", `${base}^{commit}`]).then(
      () => true,
      () => false,
    );
    if (!known) await git(listed.top, ["fetch", "--quiet", "origin", base], { timeoutMs: 60_000 });
    const workflow = await testWorkflow(listed.top, base, copy.commit);
    // Asked again later, since the workflow may reach the default branch while the run waits.
    candidate.why = "why" in workflow ? workflow.why : undefined;
    if ("why" in workflow) return;
    if (!workflow.input && listed.runs.length !== 1) return;
    const left = this.minutesLeft();
    if (left < workflow.timeoutMinutes) return;
    if ((await repo.forge.findProject(repo.fullName))?.private !== true) return;
    const key = `${repo.fullName}#${candidate.name}`;
    const usual = this.state.usual[key];
    const expected = expectedFurtherWaitMinutes(await this.options.journal(), waitedMs);
    const here = median(usual?.here ?? []);
    const there = median(usual?.github ?? []);
    const github = await this.options.decide(candidate.taskId, {
      test: candidate.name,
      minutesWaited: waitedMs / 60_000,
      runsAhead: run.ahead,
      ...(expected === undefined ? {} : { expectedFurtherWaitMinutes: expected }),
      ...(here === undefined ? {} : { usualMinutesHere: here }),
      ...(there === undefined ? {} : { usualMinutesOnGithub: there }),
      githubMinutesLeft: left,
    });
    const still = this.options.line.snapshot().runs.find((one) => one.id === holdId);
    if (!github || still?.state !== "waiting") return;
    const id = randomUUID().slice(0, 8);
    const record: GithubRunRecord = {
      id,
      taskId: candidate.taskId,
      repoId: repo.repoId,
      repo: repo.fullName,
      name: candidate.name,
      tree: copy.tree,
      branch: `${RUN_BRANCH_PREFIX}${id}`,
      dispatchedAt: this.now(),
      timeoutMinutes: workflow.timeoutMinutes,
      phase: "dispatched",
      holdId,
    };
    // Saved before the push, so a quit part way still finds the branch to delete.
    this.state.runs.push(record);
    if (!(await this.save())) return this.drop(record);
    try {
      await (this.options.push ?? pushRunBranch)(listed.top, copy.commit, record.branch);
      await repo.forge.workflows.dispatch(
        workflow.file,
        record.branch,
        workflow.input ? { [workflow.input]: candidate.name } : undefined,
      );
    } catch (error) {
      // i18n-exempt: served to the crewmate by the load command
      candidate.refused = `GitHub could not start it (${(error as Error).message})`;
      await repo.forge.deleteBranch(record.branch);
      this.drop(record);
    }
  }

  private async advance(record: GithubRunRecord): Promise<void> {
    const age = this.now() - record.dispatchedAt;
    if (age > record.timeoutMinutes * 60_000 + OVERDUE_GRACE_MS)
      // i18n-exempt: served to the crewmate by the load command
      this.takeHome(record, "GitHub did not finish it within its time limit");
    const repo = this.options.repo(record.taskId) ?? this.options.repoById(record.repoId);
    if (record.phase === "done" && age <= RECORD_KEPT_MS) return;
    // Kept without a sign-in, so its branch is still deleted once one is back.
    // i18n-exempt: served to the crewmate by the load command
    if (!repo && record.phase !== "done") throw new Error("the project's GitHub sign-in is gone");
    if (age > RECORD_KEPT_MS) {
      if (record.phase !== "done") await repo?.forge.deleteBranch(record.branch);
      if (record.holdId) this.options.line.takeBack(record.holdId);
      this.drop(record);
      return;
    }
    if (!repo) return;
    const { workflows } = repo.forge;
    const run =
      record.runId === undefined
        ? await workflows.runOnBranch(record.branch)
        : await workflows.run(record.runId);
    if (!run) {
      // GitHub lists a run some seconds after its dispatch, so a cancelled one is waited for too.
      if (age > NEVER_LISTED_MS) {
        await repo.forge.deleteBranch(record.branch);
        // i18n-exempt: served to the crewmate by the load command
        this.giveBack(record, "GitHub never started it");
      }
      return;
    }
    if (record.runId !== run.id) {
      record.runId = run.id;
      this.save();
    }
    if (run.status !== "completed") {
      if (record.phase === "cancelling") await workflows.cancel(run.id);
      else if (record.phase === "dispatched") {
        const { jobs } = await workflows.jobs(run.id);
        if (!jobs.some((job) => job.status === "in_progress")) return;
        if (record.holdId && !this.options.line.handOver(record.holdId))
          record.phase = "cancelling";
        else record.phase = "running";
        this.save();
      }
      return;
    }
    await this.finish(record, repo, run.id);
  }

  /** The record goes and its run, if still waiting, takes its old place again. */
  private giveBack(record: GithubRunRecord, why: string): void {
    if (record.holdId && record.phase !== "cancelling") {
      const candidate = this.candidates.get(record.holdId);
      if (candidate) candidate.refused = why;
      this.options.line.takeBack(record.holdId);
    }
    this.drop(record);
  }

  private async finish(record: GithubRunRecord, repo: GithubRepo, runId: number): Promise<void> {
    const { workflows } = repo.forge;
    const { jobs } = await workflows.jobs(runId);
    // GitHub bills each job's time rounded up to a whole minute.
    const billed = jobs.reduce(
      (sum, job) =>
        job.startedAt !== undefined && job.finishedAt !== undefined && job.conclusion !== "skipped"
          ? sum + Math.ceil(Math.max(0, job.finishedAt - job.startedAt) / 60_000)
          : sum,
      0,
    );
    const result =
      record.phase === "cancelling" ? undefined : await this.collect(record, repo, runId);
    await repo.forge.deleteBranch(record.branch);
    const at = month(this.now());
    this.state.minutes[at] = (this.state.minutes[at] ?? 0) + billed;
    if (!result) {
      // i18n-exempt: served to the crewmate by the load command
      this.giveBack(record, "GitHub's run ended without the tests' exit code");
      return;
    }
    // A machine that started and finished between two passes takes the run over now.
    if (
      record.holdId &&
      record.phase === "dispatched" &&
      !this.options.line.handOver(record.holdId)
    ) {
      this.drop(record);
      return;
    }
    record.phase = "done";
    record.exitCode = result.code;
    record.folder = result.folder;
    this.remember(record.repo, record.name, "github", this.now() - record.dispatchedAt);
    if (record.holdId) this.options.line.githubDone(record.holdId);
    this.save();
  }

  /** The artifact unpacked, when it says how the tests exited; anything less is a broken run. */
  private async collect(
    record: GithubRunRecord,
    repo: GithubRepo,
    runId: number,
  ): Promise<{ code: number; folder: string } | undefined> {
    const { workflows } = repo.forge;
    const [artifact, ...more] = await workflows.artifacts(runId);
    if (!artifact || more.length || artifact.expired) return undefined;
    const { bytes } = await workflows.download(runId, artifact.id);
    const folder = this.options.resultsDir(record.taskId, record.id);
    await unpack(bytes, folder);
    const code = await exitCodeIn(folder);
    return code === undefined ? undefined : { code, folder };
  }
}

async function unpack(bytes: Uint8Array, folder: string): Promise<void> {
  const archive = {
    size: bytes.length,
    read: async (start: number, end: number) => bytes.subarray(start, end),
  };
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  let unpacked = 0;
  for (const entry of await zipEntries(archive, WORKFLOW_ARTIFACT_MAX_BYTES)) {
    if (entry.name.endsWith("/")) continue;
    const path = resolve(folder, entry.name);
    unpacked += entry.size;
    // A name that climbs out, or an archive far past its download, is not the workflow's.
    if (!path.startsWith(`${resolve(folder)}${sep}`) || unpacked > 8 * WORKFLOW_ARTIFACT_MAX_BYTES)
      throw new Error(`The result file ${basename(entry.name)} could not be unpacked safely.`);
    await mkdir(dirname(path), { recursive: true });
    const chunks: Uint8Array[] = [];
    for await (const chunk of zipFile(archive, entry)) chunks.push(chunk);
    await writeFile(path, Buffer.concat(chunks));
  }
}

async function exitCodeIn(folder: string): Promise<number | undefined> {
  const names = await readdir(folder);
  if (!names.includes("exit-code.txt")) return undefined;
  const text = (await readFile(join(folder, "exit-code.txt"), "utf8")).trim();
  return /^\d{1,3}$/.test(text) ? Number(text) : undefined;
}
