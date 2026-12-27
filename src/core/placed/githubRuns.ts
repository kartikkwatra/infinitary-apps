import { createHash, randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { LoadDemand, LoadRun, LoadSnapshot } from "@shared/load";
import { z } from "zod";
import { git } from "../workspace/git";
import { type Codespaces, MACHINE_IDLE_MINUTES, machineName, type RunMachine } from "./codespaces";
import { expectedFurtherWaitMinutes, type GithubRunFacts } from "./githubRunChoice";
import { declaredOutputs, exportTree, homePathOutside, snapshotCopy } from "./githubRunCopy";
import {
  fetchOutputs,
  killRemote,
  launchRemote,
  pollRemote,
  prepareRemote,
  REMOTE_RUN_MINUTES,
  type RemoteState,
  remoteLog,
  type SentRun,
} from "./githubRunRemote";
import { fingerprints, takeOutputs } from "./githubRunReturn";
import { MemoryCeiling, missingOn, reachesKvm } from "./ownComputerRemote";
import { mostProcessors, type OwnComputer, type OwnComputers } from "./ownComputers";
import { type MemoryUse, stillToTake } from "./sentRunRoom";

/**
 * Sends a heavy run its starter declared able to leave, still waiting in this
 * computer's line, to another of the person's computers when the decision
 * model says its turn here is not soon and one is free, else to a GitHub
 * Codespace when it says the run would finish sooner there, and hands the
 * result back to the run's own wrapper (docs/heavy-runs.md, "Running on
 * another of your computers" and "Running on GitHub"). The run keeps its
 * place until the other machine starts it, and the line's own admission wins
 * any tie. Sole writer of `github-runs.json`.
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
/** Peaks a run was measured at fewer times than this say little of what it needs. */
const ENOUGH_READINGS = 5;
/** Room above the highest measured peak: a run's memory differs from one to the next. */
const PEAK_HEADROOM = 1.25;
/** Looks at a run's memory kept: enough to reach back past the oldest reading still used. */
const USES_KEPT = 6;
// i18n-exempt: served to the crewmate by the load command
const NO_KVM = "it needs KVM, which GitHub's machine does not have";
/** What a run that met its memory ceiling needs there next time, as a share of that ceiling. */
const NEED_GROWTH = 1.5;

/** What is known of a command on one of the person's own computers. */
const ownCommandSchema = z.object({
  /** The working copy its last failing run there had. */
  failed: z.string().optional(),
  /** It failed there and passed here with the same code. */
  stays: z.boolean().optional(),
  /** Recent minutes to a result. */
  minutes: z.array(z.number()).optional(),
  /** It needs at least this, since a lower ceiling stopped it. */
  memoryBytes: z.number().optional(),
});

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
  /** The most memory its recent runs here were measured at. */
  peaks: z.array(z.number()).optional(),
  /** By the device id of each of the person's own computers it was sent to. */
  own: z.record(z.string(), ownCommandSchema).optional(),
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
  /**
   * The person's own computer it was sent to, the memory it may use there, and
   * what it was sent for. Absent for GitHub; `reserve` is absent from a run an
   * older app sent.
   */
  computer: z
    .object({
      id: z.string(),
      label: z.string(),
      memoryBytes: z.number(),
      reserve: z.object({ cpu: z.number(), memoryBytes: z.number() }).optional(),
    })
    .optional(),
  pid: z.number().int().optional(),
  startedAt: z.number().optional(),
  exitCode: z.number().int().optional(),
  folder: z.string().optional(),
});
type GithubRunRecord = z.infer<typeof recordSchema>;

/** Where a run goes, or that it stays, with why where the crewmate should know. */
type Target =
  | { cores: number; computer?: NonNullable<GithubRunRecord["computer"]> }
  | { stays: string | undefined };

/** The files whose tools mise installs (`prepareRemote`). */
const MISE_FILES = ["mise.toml", ".mise.toml", ".tool-versions"];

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
  | { state: "github-done"; code: number; folder: string }
  | { state: "elsewhere"; computer: string }
  | { state: "elsewhere-done"; computer: string; code: number; folder: string };

/**
 * What a claim's answer gains once its run was sent, or why it was not. `program` asks the wrapper for the
 * run's own words, and `github` says why a run waits here.
 */
export type GithubClaim = Partial<
  (GithubRunAnswer & { githubMinutes?: number; elsewhereMinutes?: number }) | { github: string }
> & { program?: "wanted" };

/**
 * What a claim says of its run: its command's digest and its declaration.
 * `needsKvm` bars GitHub, whose machines have none.
 */
export type GithubDeclared = { command?: string; leave?: string; needsKvm?: true };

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
  leave: (holdId: string, bring: string, needsKvm?: true) => string | undefined;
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
  needsKvm?: true;
  argv?: string[];
  askedAt?: number;
  /** The working copy the scan last refused, and what it said. */
  refusedCopy?: { tree: string; why: string };
  /** GitHub could not finish it, so it stays here. */
  refused?: string;
  /** The person's own computers that could not take or finish it. */
  passedOver?: Set<string>;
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
    /** `computer` names one of the person's own; absent for GitHub. */
    handOver: (holdId: string, computer?: string) => boolean;
    /** The most memory a run that just left was measured at, and how often. */
    peak: (holdId: string) => { peakBytes?: number; readings: number } | undefined;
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
  /** The memory each run on the person's own computers was seen using, by record id. */
  private readonly uses = new Map<string, MemoryUse[]>();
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
  private computers: OwnComputers | undefined;
  /** Runs a quit cut off while one of the person's own computers was setting them up. */
  private cutOff: GithubRunRecord[] = [];

  constructor(private readonly options: GithubRunsOptions) {
    this.ready = this.load().then((saved) => {
      // A restart ended every wrapper and every preparation: a run is picked up
      // again by its next claim.
      this.loadedAt = this.now();
      this.cutOff = saved.runs.filter((record) => record.phase === "preparing" && record.computer);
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

  /** The person's own computers, once what reads them is there. */
  attachComputers(computers: OwnComputers): void {
    this.computers = computers;
    void this.ready.then(() => {
      for (const record of this.cutOff.splice(0)) this.stopOwn(record);
    });
  }

  /** Stops the run on the person's own computer it was sent to. */
  private stopOwn(record: GithubRunRecord): void {
    if (!record.computer) return;
    void this.computers
      ?.open(record.computer, AbortSignal.timeout(2 * 60_000))
      .then((open) => killRemote(open, remoteOf(record), undefined))
      // i18n-exempt: a log line
      .catch((error) => this.warn(`a cancelled run may still run there: ${error.message}`));
  }

  /** Whether a sent run is on, or on its way to, this computer of the person's own. */
  sentTo(id: string): boolean {
    return this.sentRuns(id).length > 0;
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
        if (onGithub) {
          const minutes = Math.floor(onGithub.sinceMs / 60_000);
          const answer = this.answer(run.id);
          return "computer" in answer
            ? { ...answer, elsewhereMinutes: minutes }
            : { ...answer, githubMinutes: minutes };
        }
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
      leave: (holdId, bring, needsKvm) => {
        const candidate = own(holdId);
        const run = this.run(holdId);
        if (!candidate || run?.state !== "waiting" || run.onGithub)
          // i18n-exempt: served to the crewmate by the load command
          return "Only a run of yours that is waiting in line here can be declared.";
        const outputs = declaredOutputs(bring, candidate.top, candidate.cwd);
        // i18n-exempt: served to the crewmate by the load command
        if ("invalid" in outputs) return outputs.invalid;
        candidate.bring = bring;
        if (needsKvm) {
          candidate.needsKvm = true;
          // GitHub may be setting up for it already, before it was said to need KVM.
          for (const record of this.state.runs.filter((one) => one.holdId === holdId))
            if (!record.computer) this.drop(record);
        }
        delete candidate.refused;
        delete candidate.why;
        return undefined;
      },
      ended: (holdId, code) => {
        const candidate = own(holdId);
        if (!candidate?.passTree || code !== 0) return;
        const command = this.command(candidate.key);
        const wrong = [command, ...Object.values(command.own ?? {})].filter(
          (place) => place.failed === candidate.passTree,
        );
        for (const place of wrong) {
          place.stays = true;
          delete place.failed;
        }
        if (wrong.length) void this.save();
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
      ...(declared.needsKvm ? { needsKvm: true } : {}),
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
      if (
        !copy ||
        !("tree" in copy) ||
        record.tree !== copy.tree ||
        record.top !== candidate.top ||
        (candidate.needsKvm && !record.computer)
      ) {
        this.drop(record);
        continue;
      }
      record.holdId = holdId;
      if (!this.options.line.handOver(holdId, record.computer?.label)) {
        this.drop(record);
        continue;
      }
      if (record.phase === "done") this.options.line.githubDone(holdId);
      else this.drive(record, (signal) => this.rejoin(record, signal));
      void this.save();
    }
  }

  /** The working copy a command that failed elsewhere starts here with, read before it starts. */
  private async startedHere(candidate: Candidate): Promise<void> {
    const command = this.state.commands[candidate.key];
    const failed = [command, ...Object.values(command?.own ?? {})].some((place) => place?.failed);
    if (!failed || candidate.passTree) return;
    const copy = await snapshotCopy(candidate.top).catch(() => undefined);
    if (copy && "tree" in copy) candidate.passTree = copy.tree;
  }

  /** What the claim of a run the line shows as sent answers. */
  private answer(holdId: string): GithubRunAnswer {
    const record = this.state.runs.find((record) => record.holdId === holdId);
    const computer = record?.computer?.label;
    if (record?.phase !== "done" || record.exitCode === undefined || !record.folder)
      return computer ? { state: "elsewhere", computer } : { state: "github" };
    const result = { code: record.exitCode, folder: record.folder };
    return computer
      ? { state: "elsewhere-done", computer, ...result }
      : { state: "github-done", ...result };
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
          const peak = this.options.line.peak(holdId);
          if (peak?.peakBytes && peak.readings >= ENOUGH_READINGS) {
            const command = this.command(candidate.key);
            command.peaks = [...(command.peaks ?? []), peak.peakBytes].slice(-DURATIONS_KEPT);
          }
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

  /** Ends a record's work, stopping its command where it was sent if it may still run. */
  private drop(record: GithubRunRecord): void {
    if (!this.state.runs.includes(record)) return;
    this.state.runs = this.state.runs.filter((other) => other !== record);
    this.drives.get(record.id)?.abort();
    this.drives.delete(record.id);
    this.uses.delete(record.id);
    // Its setup is stopped too: that computer has other work, and no one stops it for being idle.
    if (record.computer && record.phase !== "done") this.stopOwn(record);
    else if (record.phase === "running" && record.machine && record.pid) {
      const limit = AbortSignal.timeout(2 * 60_000);
      const { machine, pid } = record;
      // A stopped machine runs nothing, and starting one to say so would spend core-hours.
      void this.options.codespaces
        .running(machine, limit)
        .then((open) => open && killRemote(open, remoteOf(record), pid))
        // i18n-exempt: a log line
        .catch((error) => this.warn(`a cancelled run may still run there: ${error.message}`));
    }
    void this.save();
  }

  /** The record goes and its run, if still waiting, takes its old place again. */
  private giveBack(record: GithubRunRecord, error: Error): void {
    if (!this.state.runs.includes(record)) return;
    if (record.computer && error instanceof MemoryCeiling)
      this.there(record.key, record.computer.id).memoryBytes =
        record.computer.memoryBytes * NEED_GROWTH;
    if (record.holdId) {
      const candidate = this.candidates.get(record.holdId);
      if (candidate && record.computer) {
        this.passOver(candidate, record.computer.id);
        candidate.why = error.message;
        // It was already due, so GitHub is asked about at the next look.
        delete candidate.askedAt;
      } else if (candidate) candidate.refused = error.message;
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
      this.giveBack(record, error as Error);
    });
  }

  /** What is known of the command on one of the person's own computers, kept as it changes. */
  private there(key: string, computer: string): z.infer<typeof ownCommandSchema> {
    const command = this.command(key);
    command.own ??= {};
    command.own[computer] ??= {};
    return command.own[computer];
  }

  private passOver(candidate: Candidate, computer: string): void {
    candidate.passedOver ??= new Set();
    candidate.passedOver.add(computer);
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
      this.now() - (candidate.askedAt ?? Number.NEGATIVE_INFINITY) < GITHUB_ASK_AFTER_MS
    )
      return;
    // One sent run at a time on GitHub, whose hours are few; the person's own
    // computers hold as many as they have room for.
    const github = !this.state.runs.some((record) => record.phase !== "done" && !record.computer);
    await this.computers?.refresh();
    const own = this.free(candidate, run);
    if (!github && own.length === 0) return;
    candidate.askedAt = this.now();
    try {
      candidate.why = await this.send(holdId, candidate, run, waitedMs, own, github);
    } catch (error) {
      candidate.why = (error as Error).message;
      // i18n-exempt: a log line
      this.warn(`a run stays here: ${candidate.why}`);
    }
  }

  /**
   * The memory a run needs, by what its command was measured at here: a
   * declaration is often far above it, and stands only where nothing was
   * measured (docs/heavy-runs.md, "Running on another of your computers").
   */
  private needs(key: string, run: LoadRun, computer: string): number {
    const command = this.state.commands[key];
    const measured = command?.peaks?.length
      ? Math.max(...command.peaks) * PEAK_HEADROOM
      : run.demand.memoryBytes;
    return Math.max(measured, command?.own?.[computer]?.memoryBytes ?? 0);
  }

  /** The runs on, or on their way to, this computer of the person's own. */
  private sentRuns(id: string): GithubRunRecord[] {
    return this.state.runs.filter(
      (record) => record.phase !== "done" && record.computer?.id === id,
    );
  }

  /** What the runs sent there, `except` aside, may still take beyond its reading. */
  private taken(id: string, readAt: number, except?: GithubRunRecord): LoadDemand {
    const runs = this.sentRuns(id).filter((record) => record !== except);
    return stillToTake(
      runs.flatMap(({ id: run, computer, cores, startedAt }) =>
        computer
          ? {
              reserve: computer.reserve ?? { cpu: cores, memoryBytes: computer.memoryBytes },
              ceilingBytes: computer.memoryBytes,
              ...(startedAt === undefined ? {} : { startedAt }),
              uses: this.uses.get(run) ?? [],
            }
          : [],
      ),
      readAt,
    );
  }

  /** The person's own computers that could take the run now. */
  private free(candidate: Candidate, run: LoadRun): OwnComputer[] {
    const known = this.state.commands[candidate.key]?.own;
    return (
      this.computers
        ?.free(
          (id) => ({ cpu: run.demand.cpu, memoryBytes: this.needs(candidate.key, run, id) }),
          (id, readAt) => this.taken(id, readAt),
        )
        .filter(
          ({ id }) =>
            // A working copy has one checkout there, which a second run's files would replace.
            !this.sentRuns(id).some(({ top }) => nested(top, candidate.top)) &&
            !candidate.passedOver?.has(id) &&
            known?.[id]?.stays !== true,
        ) ?? []
    );
  }

  /** Sends the run, or answers why it waits here. */
  private async send(
    holdId: string,
    candidate: Candidate,
    run: LoadRun,
    waitedMs: number,
    own: OwnComputer[],
    github: boolean,
  ): Promise<string | undefined> {
    const argv = candidate.argv ?? [];
    const command = this.state.commands[candidate.key] ?? { at: this.now() };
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
    const target =
      (await this.toOwn(candidate, run, command, waitedMs, own)) ??
      (github ? await this.toGithub(candidate, run, command, waitedMs) : { stays: candidate.why });
    if ("stays" in target) return target.stays;
    // Read before the copy: an output edited after this is never replaced.
    const before = await fingerprints(candidate.top, outputs.outputs);
    const copy = await snapshotCopy(candidate.top);
    if ("keeps" in copy) return copy.keeps;
    if (!target.computer && command.failed === copy.tree)
      // i18n-exempt: served to the crewmate by the load command
      return "GitHub already failed it on this code";
    if (!target.computer && candidate.refusedCopy?.tree === copy.tree)
      return candidate.refusedCopy.why;

    const folder = await mkdtemp(join(tmpdir(), "infinitary-sent-"));
    let handed = false;
    try {
      const files = await exportTree(candidate.top, copy.tree, folder);
      // The files stay with the person on their own computer; only GitHub's machine is scanned for.
      const why = target.computer ? undefined : await this.leaked(folder, argv);
      if (why) {
        candidate.refusedCopy = { tree: copy.tree, why };
        return why;
      }
      if (this.run(holdId)?.state !== "waiting") return undefined;
      // It may have been declared since the target was chosen.
      if (!target.computer && candidate.needsKvm) return NO_KVM;
      const record: GithubRunRecord = {
        id: randomUUID().slice(0, 8),
        taskId: candidate.taskId,
        key: candidate.key,
        tree: copy.tree,
        top: candidate.top,
        cwd: candidate.cwd,
        outputs: outputs.outputs,
        before: Object.fromEntries(before),
        cores: target.cores,
        ...(target.computer ? { computer: target.computer } : {}),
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

  /** What the secret scan found in the files and words a run takes to GitHub. */
  private async leaked(folder: string, argv: string[]): Promise<string | undefined> {
    const words = join(folder, `.infinitary-command-${randomUUID()}`);
    await writeFile(words, argv.join("\n"));
    const leaked = await this.options.scan(folder);
    await rm(words);
    if (!leaked) return undefined;
    return leaked === basename(words)
      ? // i18n-exempt: served to the crewmate by the load command
        "the secret scan found a secret in the command"
      : // i18n-exempt: served to the crewmate by the load command
        `the secret scan found a secret in ${JSON.stringify(leaked)}`;
  }

  /**
   * One of the person's own computers with room and the tools, when the
   * decision model says the run's turn here is not soon; `stays` when it says
   * anything else, and nothing when none of them can take it.
   */
  private async toOwn(
    candidate: Candidate,
    run: LoadRun,
    command: Command,
    waitedMs: number,
    own: OwnComputer[],
  ): Promise<Target | undefined> {
    const { computers } = this;
    if (!computers) return undefined;
    for (const computer of own) {
      const known = command.own?.[computer.id];
      if (known?.failed) {
        const copy = await snapshotCopy(candidate.top);
        if ("tree" in copy && copy.tree === known.failed) continue;
      }
      const why = await this.unfit(candidate, computer).catch((error) => (error as Error).message);
      if (why) {
        this.passOver(candidate, computer.id);
        candidate.why = why;
        // i18n-exempt: a log line
        this.warn(`a waiting run does not go to ${computer.label}: ${why}`);
        continue;
      }
      const there = median(known?.minutes);
      const sooner = await computers.sooner(candidate.taskId, {
        ...(await this.waitFacts(command, run, waitedMs)),
        ...(there === undefined ? {} : { usualMinutesThere: there }),
        processorsThere: computer.processors,
      });
      if (!sooner) return { stays: undefined };
      const needed = this.needs(candidate.key, run, computer.id);
      const { id, label, roomBytes } = computer;
      return {
        cores: computer.processors,
        computer: {
          id,
          label,
          memoryBytes: Math.min(roomBytes, Math.max(needed, run.demand.memoryBytes)),
          reserve: {
            cpu: Math.min(run.demand.cpu, mostProcessors(computer.processors)),
            memoryBytes: needed,
          },
        },
      };
    }
    return undefined;
  }

  /** Why the run cannot go to this computer though it is free. */
  private async unfit(candidate: Candidate, computer: OwnComputer): Promise<string | undefined> {
    const { computers } = this;
    if (!computers) return undefined;
    const refusal = await computers.refusal(candidate.taskId, computer);
    if (refusal) return refusal;
    const limit = AbortSignal.timeout(60_000);
    const machine = await computers.open(computer, limit);
    const pinned = await Promise.any(
      MISE_FILES.map((file) => access(join(candidate.top, file))),
    ).then(
      () => true,
      () => false,
    );
    const [program = ""] = candidate.argv ?? [];
    // A program named by its path is one of the checkout's own files or the system's.
    const needed = pinned ? "mise" : program.includes("/") ? undefined : program;
    const missing = await missingOn(machine, needed, limit);
    // i18n-exempt: served to the crewmate by the load command
    if (missing) return `${missing} is not on ${computer.label}`;
    if (candidate.needsKvm && !(await reachesKvm(machine, limit)))
      // i18n-exempt: served to the crewmate by the load command
      return `${computer.label} has no KVM its user can use`;
    return undefined;
  }

  private async waitFacts(command: Command, run: LoadRun, waitedMs: number) {
    const expected = expectedFurtherWaitMinutes(await this.options.journal(), waitedMs);
    const here = median(command.here);
    return {
      minutesWaited: waitedMs / 60_000,
      runsAhead: run.ahead,
      ...(expected === undefined ? {} : { expectedFurtherWaitMinutes: expected }),
      ...(here === undefined ? {} : { usualMinutesHere: here }),
    };
  }

  private async toGithub(
    candidate: Candidate,
    run: LoadRun,
    command: Command,
    waitedMs: number,
  ): Promise<Target> {
    // i18n-exempt: served to the crewmate by the load command
    if (command.stays) return { stays: "it failed on GitHub and passed here with the same code" };
    if (candidate.needsKvm)
      // Why another computer could not take it says more than why GitHub never does.
      return { stays: (candidate.passedOver?.size && candidate.why) || NO_KVM };
    if (run.demand.memoryBytes > LARGEST_MEMORY_BYTES)
      // i18n-exempt: served to the crewmate by the load command
      return { stays: "it declares more memory than GitHub's machine has" };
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
    if ("why" in account) return { stays: account.why };
    const used = Math.max(this.coreHoursCounted(), account.usedCoreHours ?? 0);
    const left = account.freeCoreHours - used;
    if (left < (cores * (REMOTE_RUN_MINUTES + MACHINE_STOP_AFTER_MS / 60_000)) / 60)
      // i18n-exempt: served to the crewmate by the load command
      return { stays: "this month's free GitHub core-hours are nearly used up" };
    const there = median(cores === LARGE_CORES ? command.github4 : command.github2);
    const github = await this.options.decide(candidate.taskId, {
      ...(await this.waitFacts(command, run, waitedMs)),
      ...(there === undefined ? {} : { usualMinutesOnGithub: there }),
      githubCoreHoursLeft: left,
      machineCores: cores,
    });
    return github ? { cores } : { stays: undefined };
  }

  private async dispatch(
    record: GithubRunRecord,
    argv: string[],
    folder: string,
    files: string[],
    signal: AbortSignal,
  ): Promise<void> {
    const machine = record.computer
      ? await this.ownMachine(record.computer, signal)
      : await this.githubMachine(record, signal);
    const remote = remoteOf(record);
    await prepareRemote(machine, remote, folder, files, argv[0] as string, signal);
    signal.throwIfAborted();
    const { holdId } = record;
    if (record.computer) await this.stillFits(record, record.computer);
    if (!holdId || !this.options.line.handOver(holdId, record.computer?.label))
      return this.drop(record);
    record.pid = await launchRemote(machine, remote, argv, signal);
    record.phase = "running";
    record.startedAt = this.now();
    await this.save();
    await this.watch(record, machine, signal);
  }

  /** Its own work may have started or grown while the files were sent and set up. */
  private async stillFits(
    record: GithubRunRecord,
    computer: { id: string; label: string },
  ): Promise<void> {
    const run = record.holdId ? this.run(record.holdId) : undefined;
    if (!run) return;
    await this.computers?.refresh("now");
    const fits = this.computers
      ?.free(
        (id) => ({ cpu: 0, memoryBytes: this.needs(record.key, run, id) }),
        // Its files are already there, so only too little memory turns it away now.
        (id, readAt) => ({ ...this.taken(id, readAt, record), cpu: 0 }),
      )
      .some(({ id }) => id === computer.id);
    // i18n-exempt: served to the crewmate by the load command
    if (!fits) throw new Error(`${computer.label} no longer has room for it`);
  }

  private ownMachine(
    computer: { id: string; label: string },
    signal: AbortSignal,
  ): Promise<RunMachine> {
    // i18n-exempt: served to the crewmate by the load command
    if (!this.computers) throw new Error(`${computer.label} cannot be reached yet`);
    return this.computers.open(computer, signal);
  }

  private async githubMachine(record: GithubRunRecord, signal: AbortSignal): Promise<RunMachine> {
    const opening = this.now();
    return this.options.codespaces.open(
      record.cores,
      async (name, cores) => {
        record.machine = name;
        this.using(name, cores, opening);
        await this.stopping.get(name);
      },
      signal,
    );
  }

  private async rejoin(record: GithubRunRecord, signal: AbortSignal): Promise<void> {
    if (record.computer)
      return this.watch(record, await this.ownMachine(record.computer, signal), signal);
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
    const { pid } = record;
    const named = machineName(machine);
    let failingSince: number | undefined;
    for (;;) {
      await pause(this.options.pollMs ?? GITHUB_POLL_MS, signal);
      let state: RemoteState;
      try {
        const seen = await pollRemote(machine, remote, pid, signal);
        state = seen.state;
        if (seen.usedBytes !== undefined)
          this.uses.set(
            record.id,
            [...(this.uses.get(record.id) ?? []), { at: this.now(), bytes: seen.usedBytes }].slice(
              -USES_KEPT,
            ),
          );
        failingSince = undefined;
      } catch (error) {
        signal.throwIfAborted();
        failingSince ??= this.now();
        if (this.now() - failingSince < GITHUB_GIVE_UP_MS) continue;
        // i18n-exempt: served to the crewmate by the load command
        throw new Error(`${named} could not be reached (${(error as Error).message})`);
      }
      if (typeof state === "number") return this.finish(record, machine, state, signal);
      // i18n-exempt: served to the crewmate by the load command
      if (state === "gone") throw new Error(`the run on ${named} ended without an exit code`);
      if (state === "memory")
        // i18n-exempt: served to the crewmate by the load command
        throw new MemoryCeiling(`it needed more memory than ${named} had for it`);
      // i18n-exempt: served to the crewmate by the load command
      if (state === "yielded") throw new Error(`${named} was running out of memory`);
      if (this.now() - (record.startedAt ?? record.dispatchedAt) > REMOTE_RUN_MINUTES * 60_000) {
        await killRemote(machine, remote, pid);
        // i18n-exempt: served to the crewmate by the load command
        throw new Error(`${named} did not finish it within ${REMOTE_RUN_MINUTES} minutes`);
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
        `These files changed here after the run was sent, so they were left as they are. ${machine.label ?? "GitHub"}'s versions are in ${join(folder, "kept")}:\n${left.join("\n")}\n`,
      );
    this.learn(record, code);
    record.phase = "done";
    record.exitCode = code;
    record.folder = folder;
    this.drives.delete(record.id);
    this.uses.delete(record.id);
    if (record.holdId) this.options.line.githubDone(record.holdId);
    await this.save();
  }

  /** Keeps how long the finished run took where it ran, and what its exit code says of that place. */
  private learn(record: GithubRunRecord, code: number): void {
    const ms = this.now() - record.dispatchedAt;
    if (record.computer) {
      const there = this.there(record.key, record.computer.id);
      if (code !== 0) there.failed = record.tree;
      there.minutes = [...(there.minutes ?? []), ms / 60_000].slice(-DURATIONS_KEPT);
      return;
    }
    const command = this.command(record.key);
    if (code === KILLED_EXIT && record.cores < LARGE_CORES) command.large = true;
    else if (code !== 0) command.failed = record.tree;
    this.remember(record.key, record.cores < LARGE_CORES ? "github2" : "github4", ms);
  }
}

/** Whether one working copy is the other or lies inside it, as a submodule's does. */
const nested = (a: string, b: string) => `${a}/`.startsWith(`${b}/`) || `${b}/`.startsWith(`${a}/`);

const remoteOf = ({ id, top, cwd, outputs, computer }: GithubRunRecord): SentRun => ({
  id,
  top,
  cwd,
  outputs,
  ...(computer ? { memoryBytes: computer.memoryBytes } : {}),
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
