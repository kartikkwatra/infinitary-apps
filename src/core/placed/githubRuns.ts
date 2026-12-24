import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { LoadRun, LoadSnapshot } from "@shared/load";
import { z } from "zod";
import { git } from "../workspace/git";
import { type Codespaces, MACHINE_IDLE_MINUTES, type RunMachine } from "./codespaces";
import { expectedFurtherWaitMinutes, type GithubRunFacts } from "./githubRunChoice";
import { declaredOutputs, exportTree, homePathOutside, snapshotCopy } from "./githubRunCopy";
import {
  fetchOutputs,
  killRemote,
  launchRemote,
  pollRemote,
  prepareRemote,
  REMOTE_RUN_MINUTES,
  type RemoteRun,
  remoteLog,
} from "./githubRunRemote";
import { fingerprints, takeOutputs } from "./githubRunReturn";

/**
 * Sends a heavy run its starter declared able to leave, still waiting in this
 * computer's line, to a GitHub Codespace when the decision model says it would
 * finish sooner there, and hands the result back to the run's own wrapper
 * (docs/heavy-runs.md, "Running on GitHub"). The run keeps its place until
 * GitHub's machine starts it, and the line's own admission wins any tie. Sole
 * writer of `github-runs.json`.
 */

/** How long a run waits here before it is asked about, and between asks. */
export const GITHUB_ASK_AFTER_MS = 2 * 60_000;
export const GITHUB_POLL_MS = 10_000;
/** A run GitHub took whose reads have all failed this long goes back to its place. */
export const GITHUB_GIVE_UP_MS = 5 * 60_000;
/** An unused machine is stopped this long after its last run. */
export const MACHINE_STOP_AFTER_MS = 3 * 60_000;
/** A finished result nobody collected is dropped after a day. */
const RECORD_KEPT_MS = 24 * 60 * 60_000;
/**
 * After a restart, how long a run on GitHub waits for its command to be run
 * again before it is stopped there; until then it holds its machine and the
 * one send.
 */
export const REJOIN_WAIT_MS = 10 * 60_000;
/** A run that left the line is remembered this long, for the words its wrapper says last. */
const LEFT_KEPT_MS = 2 * 60_000;
const SMALL_MACHINE = { cores: 2, memoryBytes: 6 * 1024 ** 3 };
/** A run declaring more memory than this does not fit a 4-core machine's 16 GB. */
const LARGEST_MEMORY_BYTES = 14 * 1024 ** 3;
const LARGE_CORES = 4;
const DURATIONS_KEPT = 10;
const COMMANDS_KEPT = 500;
/** The kernel's out-of-memory kill, as a shell reports it. */
const KILLED_EXIT = 137;

const commandSchema = z.object({
  at: z.number(),
  /** An earlier run of the command used a container. */
  container: z.boolean().optional(),
  /** The working copy GitHub's last failing run of it had. */
  failed: z.string().optional(),
  /** It failed on GitHub and passed here with the same code. */
  stays: z.boolean().optional(),
  /** A 2-core machine ran out of memory on it. */
  large: z.boolean().optional(),
  /** Recent minutes: here, and to a result on each machine size. */
  here: z.array(z.number()).optional(),
  github2: z.array(z.number()).optional(),
  github4: z.array(z.number()).optional(),
});
type Command = z.infer<typeof commandSchema>;

const recordSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  key: z.string(),
  tree: z.string(),
  top: z.string(),
  cwd: z.string(),
  outputs: z.array(z.string()),
  /** The outputs as they stood here when the run was sent. */
  before: z.record(z.string(), z.string()),
  cores: z.number(),
  /** `preparing` keeps its place in line, `running` took the run over, `done` holds a result. */
  phase: z.enum(["preparing", "running", "done"]),
  dispatchedAt: z.number(),
  holdId: z.string().optional(),
  machine: z.string().optional(),
  pid: z.number().int().optional(),
  startedAt: z.number().optional(),
  exitCode: z.number().int().optional(),
  folder: z.string().optional(),
});
type GithubRunRecord = z.infer<typeof recordSchema>;

const stateSchema = z.object({
  /** Core-seconds this app's machines have run, by UTC month, `2027-01`. */
  usage: z.record(z.string(), z.number()),
  /** Machines started and not yet stopped, with when their time was last counted. */
  machines: z.record(z.string(), z.object({ cores: z.number(), at: z.number(), used: z.number() })),
  commands: z.record(z.string(), commandSchema),
  runs: z.array(recordSchema),
});
type State = z.infer<typeof stateSchema>;

const EMPTY: State = { usage: {}, machines: {}, commands: {}, runs: [] };

/** What a handed-over run's claim answers. */
export type GithubRunAnswer =
  | { state: "github" }
  | { state: "github-done"; code: number; folder: string };

/**
 * What a claim's answer gains from GitHub. `program` asks the wrapper for the
 * run's own words, and `github` says why a run waits here.
 */
export type GithubClaim = Partial<
  (GithubRunAnswer & { githubMinutes: number }) | { github: string }
> & { program?: "wanted" };

/** What a claim says of its run: its command's digest and its declaration. */
export type GithubDeclared = { command?: string; leave?: string };

/** One task's reach of the runs GitHub may take. */
export type TaskGithubRuns = {
  claimed: (
    run: { id?: string; state: string },
    declared: GithubDeclared,
    cwd: string,
    pid: number,
  ) => Promise<GithubClaim>;
  /** The words of a run that declared it can leave. */
  program: (holdId: string, argv: string[]) => void;
  /** Declares a waiting run late; answers why it was not taken. */
  leave: (holdId: string, bring: string) => string | undefined;
  /** The exit code of a run that ran here. */
  ended: (holdId: string, code: number) => void;
  /**
   * Whether this wrapper's run is on GitHub. Its claim is then answered at once:
   * kept, a result or a hand-over between two claims would reach it only when
   * the line's hold ran out.
   */
  away: (pid: number) => boolean;
};

/** A run in the line whose command is known. */
type Candidate = {
  taskId: string;
  cwd: string;
  top: string;
  key: string;
  bring?: string;
  argv?: string[];
  askedAt?: number;
  /** The working copy the scan last refused, and what it said. */
  refusedCopy?: { tree: string; why: string };
  /** GitHub could not finish it, so it stays here. */
  refused?: string;
  /** Why the latest look did not send it; a later look may. */
  why?: string;
  runningSince?: number;
  /** The working copy it started here with, for a command GitHub failed. */
  passTree?: string;
  leftAt?: number;
};

export type GithubRunsOptions = {
  stateFile: string;
  line: {
    snapshot: () => LoadSnapshot;
    handOver: (holdId: string) => boolean;
    githubDone: (holdId: string) => void;
    takeBack: (holdId: string) => void;
    /** The runs a container served since the last look. */
    takeContainerRuns: () => string[];
  };
  codespaces: Codespaces;
  home: string;
  /** The first file of `folder` with a secret in it, or none. */
  scan: (folder: string) => Promise<string | undefined>;
  /** Whether the decision model says GitHub; false for any other answer or a failure. */
  decide: (taskId: string, facts: GithubRunFacts) => Promise<boolean>;
  journal: () => string | Promise<string>;
  /** Where a task's results are put; removed with the task's temporary folder. */
  resultsDir: (taskId: string, id: string) => string;
  pollMs?: number;
  wallNow?: () => number;
  warn?: (words: string) => void;
};

const month = (at: number) => new Date(at).toISOString().slice(0, 7);
const median = (values: readonly number[] | undefined) =>
  values?.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : undefined;

/** The command of one folder of one repository, whichever of its working copies runs it. */
async function commandOf(cwd: string, digest: string) {
  const [top, common] = (
    await git(cwd, ["rev-parse", "--show-toplevel", "--git-common-dir"])
  ).split("\n") as [string, string];
  const folder = relative(await realpath(top), await realpath(cwd));
  const key = createHash("sha256")
    .update([await realpath(resolve(cwd, common)), folder, digest].join("\0"))
    .digest("hex");
  return { top: resolve(top), key };
}

export class GithubRuns {
  private readonly candidates = new Map<string, Candidate>();
  /** The hold each wrapper process last claimed (`away`). */
  private readonly claimants = new Map<number, string>();
  /** The work going on for each record, by record id. */
  private readonly drives = new Map<string, AbortController>();
  /** Machines being stopped, by name, so a run reopening one waits its turn. */
  private readonly stopping = new Map<string, Promise<unknown>>();
  private loadedAt = 0;
  private state: State = structuredClone(EMPTY);
  private readonly ready: Promise<void>;
  /** Writes run one at a time, each of the state as it was when asked for. */
  private writing: Promise<unknown> = Promise.resolve();
  private ticking: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(private readonly options: GithubRunsOptions) {
    this.ready = this.load().then((saved) => {
      // A restart ended every wrapper and every preparation: a run is picked up
      // again by its next claim.
      this.loadedAt = this.now();
      this.state = {
        ...saved,
        runs: saved.runs
          .filter((record) => record.phase !== "preparing")
          .map(({ holdId: _holdId, ...record }) => record),
      };
    });
  }

  private async load(): Promise<State> {
    try {
      return stateSchema.parse(JSON.parse(await readFile(this.options.stateFile, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        // i18n-exempt: a log line
        this.warn(`the saved GitHub runs could not be read: ${(error as Error).message}`);
      return structuredClone(EMPTY);
    }
  }

  private save(): Promise<void> {
    const commands = Object.entries(this.state.commands);
    if (commands.length > COMMANDS_KEPT)
      this.state.commands = Object.fromEntries(
        commands.sort(([, a], [, b]) => b.at - a.at).slice(0, COMMANDS_KEPT),
      );
    const text = JSON.stringify(this.state);
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.options.stateFile), { recursive: true, mode: 0o700 });
        const temporary = `${this.options.stateFile}.new`;
        await writeFile(temporary, text, { mode: 0o600 });
        await rename(temporary, this.options.stateFile);
      })
      // i18n-exempt: a log line
      .catch((error) => this.warn(`the GitHub runs could not be saved: ${error.message}`));
    return this.writing.then(() => undefined);
  }

  private warn(words: string): void {
    (this.options.warn ?? ((text) => console.warn(text)))(`[github-runs] ${words}`);
  }

  private now(): number {
    return (this.options.wallNow ?? Date.now)();
  }

  private run(holdId: string): LoadRun | undefined {
    return this.options.line.snapshot().runs.find((one) => one.id === holdId);
  }

  private command(key: string): Command {
    const known = this.state.commands[key] ?? { at: this.now() };
    known.at = this.now();
    this.state.commands[key] = known;
    return known;
  }

  private remember(key: string, where: "here" | "github2" | "github4", ms: number): void {
    const command = this.command(key);
    command[where] = [...(command[where] ?? []), ms / 60_000].slice(-DURATIONS_KEPT);
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), GITHUB_POLL_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const drive of this.drives.values()) drive.abort();
  }

  forTask(taskId: string): TaskGithubRuns {
    const own = (holdId: string) => {
      const candidate = this.candidates.get(holdId);
      return candidate?.taskId === taskId ? candidate : undefined;
    };
    return {
      away: (pid) => {
        const id = this.claimants.get(pid);
        if (!id) return false;
        const run = this.run(id);
        if (!run) this.claimants.delete(pid);
        return run?.onGithub !== undefined;
      },
      claimed: async (run, declared, cwd, pid) => {
        if (!run.id || !declared.command) return {};
        this.claimants.set(pid, run.id);
        await this.ready;
        await this.note(taskId, run.id, declared, cwd);
        const candidate = own(run.id);
        if (!candidate) return {};
        if (run.state === "running") await this.startedHere(candidate);
        if (run.state !== "waiting") return {};
        // Read again: picking up an earlier GitHub run hands the run over here.
        const onGithub = this.run(run.id)?.onGithub;
        if (onGithub)
          return { ...this.answer(run.id), githubMinutes: Math.floor(onGithub.sinceMs / 60_000) };
        const why = candidate.refused ?? candidate.why;
        return {
          ...(candidate.bring !== undefined && !candidate.argv
            ? { program: "wanted" as const }
            : {}),
          // i18n-exempt: a line the crewmate's shell reads, served to a model in English
          ...(why ? { github: `not used for this run, which waits here: ${why}` } : {}),
        };
      },
      program: (holdId, argv) => {
        const candidate = own(holdId);
        if (candidate && argv.length) candidate.argv = argv;
      },
      leave: (holdId, bring) => {
        const candidate = own(holdId);
        const run = this.run(holdId);
        if (!candidate || run?.state !== "waiting" || run.onGithub)
          // i18n-exempt: served to the crewmate by the load command
          return "Only a run of yours that is waiting in line here can be declared.";
        const outputs = declaredOutputs(bring, candidate.top, candidate.cwd);
        // i18n-exempt: served to the crewmate by the load command
        if ("invalid" in outputs) return outputs.invalid;
        candidate.bring = bring;
        delete candidate.refused;
        delete candidate.why;
        return undefined;
      },
      ended: (holdId, code) => {
        const candidate = own(holdId);
        if (!candidate?.passTree || code !== 0) return;
        const command = this.command(candidate.key);
        if (command.failed !== candidate.passTree) return;
        command.stays = true;
        delete command.failed;
        void this.save();
      },
    };
  }

  /** A claim named a command: remember the run, and pick up its earlier GitHub run. */
  private async note(
    taskId: string,
    holdId: string,
    declared: GithubDeclared,
    cwd: string,
  ): Promise<void> {
    const known = this.candidates.get(holdId);
    if (known) return;
    const where = await commandOf(cwd, declared.command ?? "").catch(() => undefined);
    if (!where || this.candidates.has(holdId)) return;
    const candidate: Candidate = {
      taskId,
      cwd: resolve(cwd),
      ...where,
      ...(declared.leave === undefined ? {} : { bring: declared.leave }),
    };
    this.candidates.set(holdId, candidate);
    const orphans = this.state.runs.filter(
      (record) => !record.holdId && record.taskId === taskId && record.key === where.key,
    );
    if (orphans.length === 0) return;
    // Not asked about while the earlier run is matched, or a pass between would send another.
    candidate.askedAt = this.now();
    const copy = await snapshotCopy(candidate.top).catch(() => undefined);
    for (const record of orphans) {
      // Dropped, or taken by another wrapper of the command, while the copy was read.
      if (record.holdId || !this.state.runs.includes(record)) continue;
      if (!copy || !("tree" in copy) || record.tree !== copy.tree || record.top !== candidate.top) {
        this.drop(record);
        continue;
      }
      record.holdId = holdId;
      if (!this.options.line.handOver(holdId)) {
        this.drop(record);
        continue;
      }
      if (record.phase === "done") this.options.line.githubDone(holdId);
      else this.drive(record, (signal) => this.rejoin(record, signal));
      void this.save();
    }
  }

  /** The working copy a command GitHub failed starts here with, read before it starts. */
  private async startedHere(candidate: Candidate): Promise<void> {
    if (!this.state.commands[candidate.key]?.failed || candidate.passTree) return;
    const copy = await snapshotCopy(candidate.top).catch(() => undefined);
    if (copy && "tree" in copy) candidate.passTree = copy.tree;
  }

  /** What the claim of a run the line shows as on GitHub answers. */
  private answer(holdId: string): GithubRunAnswer {
    const record = this.state.runs.find((record) => record.holdId === holdId);
    if (record?.phase !== "done" || record.exitCode === undefined || !record.folder)
      return { state: "github" };
    return { state: "github-done", code: record.exitCode, folder: record.folder };
  }

  /** One pass over the line, the open records and the machines; passes never overlap. */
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
    for (const holdId of this.options.line.takeContainerRuns()) {
      const candidate = this.candidates.get(holdId);
      if (!candidate || this.command(candidate.key).container) continue;
      this.command(candidate.key).container = true;
      void this.save();
    }
    this.follow(runs);
    for (const [holdId, candidate] of this.candidates) {
      const run = runs.get(holdId);
      if (run) await this.consider(holdId, candidate, run);
    }
    await this.machines();
    await this.writing;
  }

  /** What became of each candidate and record's run in the line. */
  private follow(runs: Map<string, LoadRun>): void {
    for (const [holdId, candidate] of this.candidates) {
      const run = runs.get(holdId);
      if (run?.state === "running") candidate.runningSince ??= this.now() - (run.runningMs ?? 0);
      if (run) continue;
      if (candidate.leftAt === undefined) {
        candidate.leftAt = this.now();
        if (candidate.runningSince !== undefined) {
          this.remember(candidate.key, "here", this.now() - candidate.runningSince);
          void this.save();
        }
      } else if (this.now() - candidate.leftAt > LEFT_KEPT_MS) this.candidates.delete(holdId);
    }
    for (const record of [...this.state.runs]) {
      if (!record.holdId) {
        const kept = record.phase === "done" ? RECORD_KEPT_MS : REJOIN_WAIT_MS;
        const since = record.phase === "done" ? record.dispatchedAt : this.loadedAt;
        if (this.now() - since > kept) this.drop(record);
        continue;
      }
      const run = runs.get(record.holdId);
      // The line started it first, or its run was cancelled or ended: GitHub's copy goes.
      if (run?.state !== "waiting") this.drop(record);
    }
  }

  /** Ends a record's work, stopping its command on GitHub if it may still run. */
  private drop(record: GithubRunRecord): void {
    if (!this.state.runs.includes(record)) return;
    this.state.runs = this.state.runs.filter((other) => other !== record);
    this.drives.get(record.id)?.abort();
    this.drives.delete(record.id);
    if (record.phase === "running" && record.machine && record.pid) {
      const { machine, pid } = record;
      const limit = AbortSignal.timeout(2 * 60_000);
      // A stopped machine runs nothing, and starting one to say so would spend core-hours.
      void this.options.codespaces
        .running(machine, limit)
        .then((open) => open && killRemote(open, pid))
        // i18n-exempt: a log line
        .catch((error) => this.warn(`a cancelled run may still run there: ${error.message}`));
    }
    void this.save();
  }

  /** The record goes and its run, if still waiting, takes its old place again. */
  private giveBack(record: GithubRunRecord, why: string): void {
    if (!this.state.runs.includes(record)) return;
    if (record.holdId) {
      const candidate = this.candidates.get(record.holdId);
      if (candidate) candidate.refused = why;
      this.options.line.takeBack(record.holdId);
    }
    this.drop(record);
  }

  private drive(record: GithubRunRecord, work: (signal: AbortSignal) => Promise<void>): void {
    const controller = new AbortController();
    this.drives.set(record.id, controller);
    void work(controller.signal).catch((error) => {
      // A quit leaves the record, and GitHub's run, for the next start.
      if (controller.signal.aborted || this.disposed) return;
      this.warn((error as Error).message);
      this.giveBack(record, (error as Error).message);
    });
  }

  private coreHoursCounted(): number {
    return (this.state.usage[month(this.now())] ?? 0) / 3600;
  }

  private count(cores: number, since: number): void {
    // GitHub stopped it by then if nothing has touched it since.
    const ms = Math.min(Math.max(0, this.now() - since), MACHINE_IDLE_MINUTES * 60_000);
    const at = month(this.now());
    this.state.usage[at] = (this.state.usage[at] ?? 0) + (cores * ms) / 1000;
  }

  /** Counts what each started machine uses, idle time too, and stops the unused. */
  private async machines(): Promise<void> {
    for (const [name, machine] of Object.entries(this.state.machines)) {
      this.count(machine.cores, machine.at);
      machine.at = this.now();
      const inUse = () =>
        this.state.runs.some((record) => record.phase !== "done" && record.machine === name);
      if (inUse()) {
        machine.used = this.now();
      } else if (this.now() - machine.used >= MACHINE_STOP_AFTER_MS) {
        const stop = this.options.codespaces.stop(name);
        this.stopping.set(
          name,
          stop.catch(() => {}),
        );
        try {
          await stop;
          // A run that reopens it meanwhile keeps it counted.
          if (!inUse()) delete this.state.machines[name];
        } catch (error) {
          // i18n-exempt: a log line
          this.warn(`a machine could not be stopped: ${(error as Error).message}`);
          if (!inUse() && this.now() - machine.used >= MACHINE_IDLE_MINUTES * 60_000)
            delete this.state.machines[name];
        } finally {
          this.stopping.delete(name);
        }
      }
      void this.save();
    }
  }

  private using(name: string, cores: number, since: number): void {
    const known = this.state.machines[name];
    if (known) known.used = this.now();
    else this.state.machines[name] = { cores, at: since, used: this.now() };
    void this.save();
  }

  private async consider(holdId: string, candidate: Candidate, run: LoadRun): Promise<void> {
    const waitedMs = run.ageMs ?? 0;
    if (
      candidate.bring === undefined ||
      !candidate.argv ||
      run.state !== "waiting" ||
      run.onGithub ||
      candidate.refused ||
      waitedMs < GITHUB_ASK_AFTER_MS ||
      this.now() - (candidate.askedAt ?? Number.NEGATIVE_INFINITY) < GITHUB_ASK_AFTER_MS ||
      // One sent run at a time.
      this.state.runs.some((record) => record.phase !== "done")
    )
      return;
    candidate.askedAt = this.now();
    try {
      candidate.why = await this.send(holdId, candidate, run, waitedMs);
    } catch (error) {
      candidate.why = (error as Error).message;
      // i18n-exempt: a log line
      this.warn(`a run stays here: ${candidate.why}`);
    }
  }

  /** Sends the run, or answers why it waits here. */
  private async send(
    holdId: string,
    candidate: Candidate,
    run: LoadRun,
    waitedMs: number,
  ): Promise<string | undefined> {
    const argv = candidate.argv ?? [];
    const command = this.state.commands[candidate.key] ?? { at: this.now() };
    // i18n-exempt: served to the crewmate by the load command
    if (command.stays) return "it failed on GitHub and passed here with the same code";
    // i18n-exempt: served to the crewmate by the load command
    if (command.container) return "an earlier run of this command used a container";
    const outputs = declaredOutputs(candidate.bring ?? "none", candidate.top, candidate.cwd);
    if ("invalid" in outputs) return outputs.invalid;
    const outside = await homePathOutside(argv, {
      home: this.options.home,
      top: candidate.top,
      cwd: candidate.cwd,
    });
    if (outside)
      // i18n-exempt: served to the crewmate by the load command
      return `it names ${outside}, which GitHub's machine does not have`;
    if (run.demand.memoryBytes > LARGEST_MEMORY_BYTES)
      // i18n-exempt: served to the crewmate by the load command
      return "it declares more memory than GitHub's machine has";
    const two = median(command.github2);
    const four = median(command.github4);
    const cores =
      run.demand.cpu > SMALL_MACHINE.cores ||
      run.demand.memoryBytes > SMALL_MACHINE.memoryBytes ||
      command.large ||
      // Twice as fast on twice the cores costs the same, so faster than that costs less.
      (two !== undefined && four !== undefined && two > 2 * four)
        ? LARGE_CORES
        : SMALL_MACHINE.cores;
    const account = await this.options.codespaces.account();
    if ("why" in account) return account.why;
    const used = Math.max(this.coreHoursCounted(), account.usedCoreHours ?? 0);
    const left = account.freeCoreHours - used;
    if (left < (cores * (REMOTE_RUN_MINUTES + MACHINE_STOP_AFTER_MS / 60_000)) / 60)
      // i18n-exempt: served to the crewmate by the load command
      return "this month's free GitHub core-hours are nearly used up";
    const there = median(cores === LARGE_CORES ? command.github4 : command.github2);
    const expected = expectedFurtherWaitMinutes(await this.options.journal(), waitedMs);
    const here = median(command.here);
    const github = await this.options.decide(candidate.taskId, {
      minutesWaited: waitedMs / 60_000,
      runsAhead: run.ahead,
      ...(expected === undefined ? {} : { expectedFurtherWaitMinutes: expected }),
      ...(here === undefined ? {} : { usualMinutesHere: here }),
      ...(there === undefined ? {} : { usualMinutesOnGithub: there }),
      githubCoreHoursLeft: left,
      machineCores: cores,
    });
    if (!github) return undefined;
    // Read before the copy: an output edited after this is never replaced.
    const before = await fingerprints(candidate.top, outputs.outputs);
    const copy = await snapshotCopy(candidate.top);
    if ("keeps" in copy) return copy.keeps;
    if (command.failed === copy.tree)
      // i18n-exempt: served to the crewmate by the load command
      return "GitHub already failed it on this code";
    if (candidate.refusedCopy?.tree === copy.tree) return candidate.refusedCopy.why;

    const folder = await mkdtemp(join(tmpdir(), "infinitary-sent-"));
    let handed = false;
    try {
      const files = await exportTree(candidate.top, copy.tree, folder);
      // The words go to GitHub too, so the scan reads them with the files.
      const words = join(folder, `.infinitary-command-${randomUUID()}`);
      await writeFile(words, argv.join("\n"));
      const leaked = await this.options.scan(folder);
      await rm(words);
      if (leaked) {
        const why =
          leaked === basename(words)
            ? // i18n-exempt: served to the crewmate by the load command
              "the secret scan found a secret in the command"
            : // i18n-exempt: served to the crewmate by the load command
              `the secret scan found a secret in ${JSON.stringify(leaked)}`;
        candidate.refusedCopy = { tree: copy.tree, why };
        return why;
      }
      if (this.run(holdId)?.state !== "waiting") return undefined;
      const record: GithubRunRecord = {
        id: randomUUID().slice(0, 8),
        taskId: candidate.taskId,
        key: candidate.key,
        tree: copy.tree,
        top: candidate.top,
        cwd: candidate.cwd,
        outputs: outputs.outputs,
        before: Object.fromEntries(before),
        cores,
        phase: "preparing",
        dispatchedAt: this.now(),
        holdId,
      };
      this.state.runs.push(record);
      await this.save();
      handed = true;
      // The pass does not wait: it goes on following the line while GitHub prepares.
      this.drive(record, async (signal) => {
        try {
          await this.dispatch(record, argv, folder, files, signal);
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
      });
      return undefined;
    } finally {
      if (!handed) await rm(folder, { recursive: true, force: true });
    }
  }

  private async dispatch(
    record: GithubRunRecord,
    argv: string[],
    folder: string,
    files: string[],
    signal: AbortSignal,
  ): Promise<void> {
    const opening = this.now();
    const machine = await this.options.codespaces.open(
      record.cores,
      async (name, cores) => {
        record.machine = name;
        this.using(name, cores, opening);
        await this.stopping.get(name);
      },
      signal,
    );
    const remote = remoteOf(record);
    await prepareRemote(machine, remote, folder, files, argv[0] as string, signal);
    signal.throwIfAborted();
    const { holdId } = record;
    if (!holdId || !this.options.line.handOver(holdId)) return this.drop(record);
    record.pid = await launchRemote(machine, remote, argv, signal);
    record.phase = "running";
    record.startedAt = this.now();
    await this.save();
    await this.watch(record, machine, signal);
  }

  private async rejoin(record: GithubRunRecord, signal: AbortSignal): Promise<void> {
    if (!record.machine) throw new Error("GitHub's run was lost");
    const opening = this.now();
    const machine = await this.options.codespaces.reopen(record.machine, signal);
    this.using(machine.name, machine.cores, opening);
    await this.watch(record, machine, signal);
  }

  /** Polls a started command until it ends, then brings its result back. */
  private async watch(
    record: GithubRunRecord,
    machine: RunMachine,
    signal: AbortSignal,
  ): Promise<void> {
    const remote = remoteOf(record);
    const pid = record.pid as number;
    let failingSince: number | undefined;
    for (;;) {
      await pause(this.options.pollMs ?? GITHUB_POLL_MS, signal);
      let state: number | "running" | "gone";
      try {
        state = await pollRemote(machine, remote, pid, signal);
        failingSince = undefined;
      } catch (error) {
        signal.throwIfAborted();
        failingSince ??= this.now();
        if (this.now() - failingSince < GITHUB_GIVE_UP_MS) continue;
        // i18n-exempt: served to the crewmate by the load command
        throw new Error(`GitHub's machine could not be reached (${(error as Error).message})`);
      }
      if (typeof state === "number") return this.finish(record, machine, state, signal);
      // i18n-exempt: served to the crewmate by the load command
      if (state === "gone") throw new Error("GitHub's run ended without an exit code");
      if (this.now() - (record.startedAt ?? record.dispatchedAt) > REMOTE_RUN_MINUTES * 60_000) {
        await killRemote(machine, pid);
        // i18n-exempt: served to the crewmate by the load command
        throw new Error(`GitHub did not finish it within ${REMOTE_RUN_MINUTES} minutes`);
      }
    }
  }

  private async finish(
    record: GithubRunRecord,
    machine: RunMachine,
    code: number,
    signal: AbortSignal,
  ): Promise<void> {
    const remote = remoteOf(record);
    const folder = this.options.resultsDir(record.taskId, record.id);
    const staging = join(folder, "returned");
    await rm(folder, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    await writeFile(join(folder, "run.log"), await remoteLog(machine, remote, signal));
    await fetchOutputs(machine, remote, staging, signal);
    signal.throwIfAborted();
    const before = new Map(Object.entries(record.before));
    const left = await takeOutputs(record.top, staging, before, join(folder, "kept"));
    await rm(staging, { recursive: true, force: true });
    if (left.length)
      await writeFile(
        join(folder, "run.notes.log"),
        // i18n-exempt: served to the crewmate by the load command
        `These files changed here after the run was sent, so they were left as they are. GitHub's versions are in ${join(folder, "kept")}:\n${left.join("\n")}\n`,
      );
    const command = this.command(record.key);
    if (code === KILLED_EXIT && record.cores < LARGE_CORES) command.large = true;
    else if (code !== 0) command.failed = record.tree;
    this.remember(
      record.key,
      record.cores < LARGE_CORES ? "github2" : "github4",
      this.now() - record.dispatchedAt,
    );
    record.phase = "done";
    record.exitCode = code;
    record.folder = folder;
    this.drives.delete(record.id);
    if (record.holdId) this.options.line.githubDone(record.holdId);
    await this.save();
  }
}

const remoteOf = ({ id, top, cwd, outputs }: GithubRunRecord): RemoteRun => ({
  id,
  top,
  cwd,
  outputs,
});

function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const aborted = () => {
      clearTimeout(timer);
      fail(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      done();
    }, ms);
    signal.addEventListener("abort", aborted, { once: true });
  });
}
