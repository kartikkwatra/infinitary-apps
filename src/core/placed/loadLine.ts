import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  LOAD_ORDER,
  type LoadDemand,
  type LoadEndedRun,
  type LoadEnding,
  type LoadPlace,
  type LoadRun,
  type LoadSnapshot,
  loadOrders,
  loadPriority,
  NORMAL_PRIORITY,
} from "@shared/load";
import {
  RESOURCE_MAX_AGE_MS,
  RESOURCE_REFRESH_MS,
  type ResourceObservation,
} from "@shared/resources";
import { z } from "zod";
import { type StepRunner, unstepped } from "../freeze/passSteps";
import type { JobStop } from "../jobs/jobManager";
import { hostPlatform } from "../platform";
import type { TaskGithubRuns } from "./githubRuns";
import { DiskHold, type LineDisk } from "./lineDisk";
import {
  CALLER_GONE,
  CLAIM_HOLD_MS,
  type ClaimHold,
  type LoadClaim,
  type LoadClaimAnswer,
  LoadClaims,
  type LoadLarge,
  MOVING_KEEPS_PLACE,
  MOVING_REFUSAL,
} from "./loadClaims";
import { ENDED_FILE, EndedRuns, type LineEnded, type LinePeak, lineEndedOf } from "./loadEnded";
import {
  callerGone,
  type LoadJobs,
  loadGroupExists,
  programExited,
  stopLoadGroup,
} from "./loadGroup";
import { appendJournal, JOURNAL_FILE } from "./loadJournal";
import { addReading, compareInLine, type InLine, round, taskHoldings } from "./loadOrder";
import { RESTART_PLACES_FILE, RestartPlaces, rejoinBehind } from "./loadRestartPlaces";
import {
  CANCEL_GRACE_MS,
  CANCELLED_WHY,
  type Held,
  heldSchema,
  type LoadCancel,
  type LoadPeak,
  type LoadReceipt,
  LoadRunCalls,
  PEAK_WAIT_MS,
} from "./loadRunCalls";
import { awaitsLinux, memoryUsedBytes } from "./memoryUsed";
import { memoryOf, type ProcessReading, readProcesses } from "./processResources";
import { processRoots } from "./processRoots";
import { nextQuietStretch, type QuietStretch } from "./quietStretch";
import { emptyCapacity, pressureBlocksAdmission, resourceCapacity } from "./resourceCapacity";
import type { CpuWindow, ProcessWindow } from "./resourceSampler";
import { type FindServers, RunPrograms } from "./runPrograms";
import { RECORDS_FILE, RunRecords, withMargin } from "./runRecords";
import { windowsJobs } from "./windowsProcesses";

export { JOURNAL_FILE, JOURNAL_MAX_BYTES } from "./loadJournal";

// i18n-exempt: a journal line for reading later, never shown in the window
const MOVING_WHY = "its task is moving to another computer";
/**
 * How long a run that fits may start ahead of a bigger run first in line,
 * counted from when that run became first (INF-9271, the captain's 5 minutes).
 * After it nothing passes. Only a run of the first run's own priority whose
 * task holds no more passes it (INF-10591, the captain's "only runs of its own
 * priority pass it"; INF-11418); a first run that a run ranking before it put
 * back, more urgent or of a task holding less, keeps the window time it used.
 * In memory only: a restart never restarts a window.
 */
export const PASSING_WINDOW_MS = 5 * 60_000;
/**
 * How long a waiting run whose wrapper or caller ended while the app ran keeps
 * its place, so the same task asking again with the same declaration rejoins
 * where it was, such as after its shell's time limit stopped the wait. In
 * memory only; a run an app restart ended keeps a saved place (`RestartPlaces`).
 */
export const KEPT_PLACE_MS = 2 * 60_000;
/**
 * How long a place given back after its task's move ended waits for the task's
 * claim (docs/heavy-runs.md, "A task that moves"). The crewmate is woken as the
 * move ends and asks again in its next turn, which may first wait for its
 * conversation to open and its dependencies to install on another computer.
 * In memory only.
 */
export const MOVED_PLACE_MS = 30 * 60_000;
/**
 * How long an admission no verified claim has collected counts as running.
 * Admission saves `running` before any wrapper hears it, and a wrapper that
 * never asks again, such as one behind a command channel that stopped
 * answering, would otherwise reserve its declaration for as long as its group
 * lives (INF-9225: four processors for 55 minutes). A working wrapper collects
 * within one claim: it asks every two seconds, and a claim ends within the
 * channel's one-minute bound. In memory only.
 */
export const UNCOLLECTED_MS = 2 * 60_000;
/**
 * How long a run that left the line keeps its measured peak for its wrapper
 * to read (`peak`), which asks as soon as its program ends. In memory only.
 */
export const ENDED_KEPT_MS = 2 * 60_000;

/** One journal line: what the line did, to which run, and what it compared against. */
export type LoadJournalEntry = {
  at: string;
  event:
    | "wait"
    | "admit"
    | "blocked"
    | "raise"
    | "exited"
    | "lapse"
    | "release"
    | "refuse"
    | "unread";
  taskId: string;
  hold?: string;
  demand?: LoadDemand;
  /** What the line reserves for the run where that is not its declaration (`RunRecords`). */
  reserve?: LoadDemand;
  /** What the line had left to give when it compared, or null without a fresh normal reading. */
  capacity?: LoadDemand | null;
  /** installed: judged against installed memory with nothing running; override: a recorded override passed it. */
  basis?: "capacity" | "installed" | "override";
  /** Blocked front's passing rule: window while smaller runs may pass (PASSING_WINDOW_MS), closed after it. */
  passing?: "window" | "closed";
  pressure?: string;
  /** A run held because its task's disk read this many free bytes, under the floor. */
  diskFreeBytes?: number;
  running?: number;
  ahead?: number;
  /** The run's task priority when it is not normal (2): 0 urgent, 1 high, 3 low. */
  priority?: number;
  /** A passing admission: the hold first in line that it started ahead of. */
  passed?: string;
  residentBytes?: number;
  /** A running hold's highest summed resident memory over the readings that measured it. */
  peakBytes?: number;
  /** Processors a running hold used on average over its readings. */
  usedCpu?: number;
  /** How many readings measured the running hold; 0 when the run ended before the first. */
  readings?: number;
  /** The app restarted while the hold ran, so its peak and readings count only readings since. */
  countedSinceRestart?: true;
  why?: string;
};
/** A task's own run as its shell finds it: its hold, state and group leader's process number. */
export type LoadGroup = { id: string; state: "waiting" | "running"; pid: number };
export type TaskLoad = {
  receipt: (input: LoadReceipt, permitted?: () => boolean) => Promise<void>;
  claim: (input: LoadClaim, hold?: ClaimHold) => Promise<LoadClaimAnswer>;
  read: () => LoadSnapshot;
  groups: () => LoadGroup[];
  cancel: (hold: string) => Promise<LoadCancel>;
  /** The peak of this task's run whose recorded caller is this live process. */
  peak: (caller: number) => Promise<LoadPeak>;
  /**
   * Stops one of this task's own background jobs by its id
   * (`JobManager.stopOwned`), on the computer whose shell runs it; none
   * when the job is another task's or has ended. Absent where no job
   * manager runs this task's shell.
   */
  stopJob?: (jobId: string) => Promise<JobStop | undefined>;
  /** Listed runs that may go to GitHub. Absent on a computer with no GitHub sign-in of its own. */
  github?: TaskGithubRuns;
};

export { type LoadJobs, loadGroupExists } from "./loadGroup";
export {
  CANCEL_GRACE_MS,
  CLAIM_HOLD_MS,
  type ClaimHold,
  type LoadCancel,
  type LoadClaim,
  type LoadClaimAnswer,
  type LoadLarge,
  type LoadPeak,
  type LoadReceipt,
  MOVING_KEEPS_PLACE,
  MOVING_REFUSAL,
  PEAK_WAIT_MS,
};

/**
 * One line on a work computer. The native wrapper is its own process-group
 * leader before it asks; admission execs the caller's program in that group.
 * The whole group, not the requesting shell or an HTTP connection, owns its
 * declared hold. Saved metadata lets living groups retain it after a restart.
 * No command, environment, process argument or credential is kept here.
 */
export class LoadLine {
  private held: Held[];
  private readonly roots = new Map<string, () => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private latest: { observation: ResourceObservation; at: number } | undefined;
  // Runtime coverage is never restored: monotonic boundaries belong to this host lifetime.
  private readonly verified = new Map<string, number>();
  private readonly covered = new Set<string>();
  private cpuEpoch: string | undefined;
  private cpuEnd = -Infinity;
  private cpuSequence = -Infinity;
  private readonly retiredEpochs = new Set<string>();
  /** Each run's resident memory; a program two runs share is in the first one's alone. */
  private measuredMemory = new Map<string, number>();
  /** Memory of programs whose runs have all left the line, such as an idle build daemon. */
  private leftMemory = 0;
  private readonly programs: RunPrograms;
  /** Whether the newest sampled reading came with a process table to measure groups by. */
  private memoryMeasured = false;
  /**
   * Memory counted as used outside every held group, read when each running run was
   * first seen running with a measured table. Insertion order is admission order.
   * Never restored: a run restored after a restart starts its baseline at its first reading.
   */
  private readonly baselines = new Map<string, number>();
  /**
   * Running holds whose admitted program has exited while other group members live on,
   * with how many living processes the newest readable table listed in each group.
   */
  private exited = new Map<string, number>();
  private readonly journaledExits = new Set<string>();
  /**
   * Each running hold's highest summed resident memory, how many readings measured it,
   * and those readings sorted. In memory only: after a restart a run counts from its first reading.
   */
  private readonly peaks = new Map<string, { bytes: number; readings: number; reads: number[] }>();
  /** Each running hold's processor time over the tables that listed its programs before and after. */
  private readonly spent = new Map<string, { cpuMs: number; overMs: number }>();
  /**
   * Every program's processor time at the newest measured table, by process number and
   * birth: a run's too when it was no run's then, as a warm daemon one later uses.
   */
  private lastCpu: { at: number; ms: Map<string, number> } | undefined;
  /** Each running hold's quiet stretch; in memory only, so a restart starts each again. */
  private readonly quiet = new Map<string, QuietStretch>();
  /** Running holds that left the line, kept until `until` so their wrapper can read their peak. */
  private leftRuns: (LoadPeak & {
    taskId: string;
    caller?: { pid: number; started: string };
    until: number;
  })[] = [];
  /**
   * Groups that left because their caller ended or their task cancelled them,
   * with the refusal a later claim from one reads.
   */
  private readonly left = new Map<string, string>();
  /**
   * Places of waiting runs that left because their group or caller ended, and
   * places the home gave back after a move (`takePlaces`), until `until` on
   * this host lifetime's clock: their join time, and their passing window's
   * start when they had been first in line.
   */
  private kept: {
    taskId: string;
    demand: LoadDemand;
    joined?: number;
    since?: number;
    until: number;
  }[] = [];
  /**
   * The home's places given back after a move (`takePlaces`) that the newest
   * order listed, kept or already taken, so an order sent again gives none twice.
   */
  private readonly placesSeen = new Set<string>();
  /** Places of waiting runs an app restart ended, saved beside the holds (#2120). */
  private readonly away: RestartPlaces;
  /** Holds restored waiting that no claim since verified: the quit ended their wrappers. */
  private readonly unclaimed = new Set<string>();
  /**
   * Holds whose wrapper may have been told to start: a claim answered running,
   * or a running hold restored after a restart, which may have been answered
   * before it. Admission alone saves `running` before any wrapper hears it, so
   * a move still takes such a hold out of the line ("A task that moves").
   */
  private readonly granted = new Set<string>();
  /**
   * When this host lifetime last answered each hold's wrapper that it starts, on the
   * wall clock: on Windows its program is born after that (`tableLaunch`).
   */
  private readonly startTold = new Map<string, number>();
  /**
   * Holds saved running when this line started: their peak and readings count only
   * this lifetime's readings, and a Windows one's program was born after its admission.
   */
  private readonly restoredRunning = new Set<string>();
  /** When this host lifetime admitted each running hold that is not yet granted. */
  private readonly admittedAt = new Map<string, number>();
  /**
   * Holds whose admission lapsed uncollected: waiting in their place, which
   * admission and the line's front skip until their wrapper's next verified claim.
   */
  private readonly uncollected = new Set<string>();
  /**
   * Waiting holds now running on GitHub (`handOver`), by when their GitHub
   * machine started. Like `uncollected`, admission and the front skip them.
   * In memory only: a restart ends their wrappers.
   */
  private readonly onGithub = new Map<string, { since: number; done?: true }>();
  /**
   * Holds their task is cancelling, each with whether its program still ran:
   * whichever pass sees the group end first, it keeps no place.
   */
  private readonly cancelling = new Map<string, boolean>();
  /**
   * When each hold's wrapper last asked, on this host lifetime's clock. Its group was alive
   * then, so a process table whose reading began earlier proves nothing about its end: the
   * sampler hands the line a table only after reading folders and memory, so a wrapper can
   * start, ask and be admitted between that table's read and its arrival (INF-12524).
   */
  private readonly asked = new Map<string, number>();
  private blocked: string | undefined;
  private readonly disk = new DiskHold();
  /** Runs the disk held at the last pass, by their disk's free bytes; each journaled once per hold. */
  private diskHeld = new Map<string, number>();
  /**
   * The run first in line and when its passing window started, on this host
   * lifetime's monotonic clock: when it became first, less the window time it
   * used before a more urgent run put it back.
   */
  private front: { id: string; since: number } | undefined;
  /**
   * Window time used by waiting runs that were first in line and are no longer,
   * because a more urgent run joined ahead of them or their priority fell.
   * Infinity is a window already over, as a restart leaves one.
   */
  private readonly used = new Map<string, number>();
  /** The restored waiting runs until priorities are known; idle: its task ran nothing then. */
  private restored: readonly { id: string; taskId: string; idle: boolean }[] | undefined;
  /** What the line had to give when it last compared the run first in line and it did not fit. */
  private room: { id: string; free: LoadDemand; reserve?: LoadDemand } | undefined;
  private failure: unknown;
  private stopped = false;
  /**
   * The sampler's newest process table and when its reading began, so a
   * claim verifies a caller it already lists without another listing.
   */
  private table: { rows: ProcessReading[]; at: number } | undefined;
  /** Held claims, each told when the line changes so it can see whether its run did. */
  private readonly listeners = new Set<() => void>();
  /** Runs that left the line, oldest first, until the home keeps them (`loadEnded.ts`). */
  private readonly unkept: EndedRuns;
  private readonly records: RunRecords;
  /** Each asking caller's command, read again at every claim, since a system reuses process numbers. */
  private readonly commands = new Map<number, string | undefined>();
  private readonly runCalls: LoadRunCalls;
  private readonly claims: LoadClaims;

  constructor(
    private readonly options: {
      stateFile: string;
      processes?: () => Promise<ProcessReading[] | null>;
      groupExists?: (group: number) => boolean;
      /**
       * Windows starts no group for the wrapper, so the line makes its asking
       * program lead a job (`WindowsJobs.lead`), answering its birth, and finds
       * a saved run's job again after a restart (`adopt`). Absent on other systems.
       */
      jobs?: LoadJobs;
      /** Finds the programs that serve a run's own from outside its tree (`usedServers`). */
      servers?: FindServers;
      /** A digest naming the command a run's leader waits to start (`commandOf`); without it every run reserves its request. */
      command?: (pid: number) => Promise<string | undefined>;
      overridden?: (taskId: string) => boolean;
      /**
       * The task's priority, 0 urgent to 3 low, read on every pass: waiting runs
       * start by it, then by the memory their task holds, then by join time.
       * Unknown, or anything but 0 to 3, is normal (2).
       */
      priority?: (taskId: string) => number | undefined;
      /**
       * Whether the task's move off this computer waits for a safe pause: its
       * waiting runs leave the line, each keeping its place with the home until
       * the move ends, and its claims are refused, so the command holding the
       * move ends. A running run stays in the line.
       */
      moving?: (taskId: string) => boolean;
      changed?: () => void;
      now?: () => number;
      /** Wall-clock time for journal lines and join times; admission keeps its monotonic clock. */
      wallClock?: () => number;
      journalFile?: string;
      /** Where the runs that left the line wait for the home to keep them (`ENDED_FILE` beside the holds). */
      endedFile?: string;
      /** Whether the task has closed, so a place a restart ended goes; a work computer's order names none. */
      closed?: (taskId: string) => boolean;
      /** How long a repeated claim waits for its run to change (`CLAIM_HOLD_MS`). */
      claimHoldMs?: number;
      /** Times each pass of its watch for the freeze recorder (`PassSteps.run`), tallied. */
      step?: StepRunner;
      /** Sends a cancelled run's whole group a signal (`stopLoadGroup`). */
      stopGroup?: (group: number, signal: "SIGTERM" | "SIGKILL") => void;
      /**
       * Where task programs run under the crew's memory ceiling, in groups on
       * Linux or the crew job on Windows, that ceiling (`startCrewWatch`): the
       * system holds every task program under it, so without a recorded
       * override the line never reserves past it.
       */
      crewCeiling?: () => number | undefined;
      /**
       * What the system did to task programs at the ceiling, which the line's
       * answers carry (`CrewMemory.reading`, `WindowsCrew.reading`).
       */
      crew?: () => LoadSnapshot["crew"];
    },
  ) {
    try {
      this.held = z.array(heldSchema).parse(JSON.parse(readFileSync(options.stateFile, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.failure = error;
      this.held = [];
    }
    this.unkept = new EndedRuns(options.endedFile ?? join(dirname(options.stateFile), ENDED_FILE));
    this.records = new RunRecords(join(dirname(options.stateFile), RECORDS_FILE));
    this.programs = new RunPrograms(options.servers);
    const places = join(dirname(options.stateFile), RESTART_PLACES_FILE);
    this.away = new RestartPlaces(places, this.wallNow(), options.closed);
    this.runCalls = new LoadRunCalls({
      check: () => this.check(),
      now: () => this.now(),
      held: () => this.held,
      commit: (next, why, keep, ending) => this.commit(next, why, keep, ending),
      processes: () => (options.processes ?? readProcesses)(),
      rowsFor: (pid) => this.tableWith(pid),
      groupExists: (group) => (options.groupExists ?? loadGroupExists)(group),
      stopGroup: () => options.stopGroup ?? stopLoadGroup(this.jobs()),
      cancelling: this.cancelling,
      left: this.left,
      peaks: this.peaks,
      verified: this.verified,
      leftRuns: () => this.leftRuns,
    });
    this.claims = new LoadClaims({
      options,
      check: () => this.check(),
      now: () => this.now(),
      wallNow: () => this.wallNow(),
      held: () => this.held,
      commit: (next, why) => this.commit(next, why),
      journal: (entry) => this.journal(entry),
      admit: () => this.admit(),
      watch: () => this.watch(),
      snapshot: () => this.snapshot(),
      runOf: (id) => this.runOf(id),
      rowsFor: (pid) => this.rowsFor(pid),
      most: () => this.most(),
      empty: () => this.empty(),
      jobs: () => this.jobs(),
      keptPlace: (taskId, demand) => this.keptPlace(taskId, demand),
      priorityOf: (taskId) => this.priorityOf(taskId),
      ranksBefore: (a, b) => this.ranksBefore(a, b),
      leaveForMoves: () => this.leaveForMoves(),
      listeners: this.listeners,
      left: this.left,
      used: this.used,
      granted: this.granted,
      startTold: this.startTold,
      admittedAt: this.admittedAt,
      unclaimed: this.unclaimed,
      uncollected: this.uncollected,
      asked: this.asked,
    });
    for (const held of this.held) {
      this.track(held);
      if (held.launch) this.verified.set(held.id, this.now());
      if (held.state === "waiting") this.unclaimed.add(held.id);
      if (held.state !== "running") continue;
      this.granted.add(held.id);
      this.restoredRunning.add(held.id);
    }
    // Saved once, so a later restart counts the same wait instead of starting it again.
    if (!this.failure && this.held.some((held) => held.joined === undefined)) {
      const joined = this.wallNow();
      const dated = this.held.map((held) =>
        held.joined === undefined ? { ...held, joined } : held,
      );
      try {
        this.commit(dated);
      } catch {
        // The join time is additive: a failed write leaves it for the next commit to
        // save, and the restored holds stay readable. Admission writes still fail closed.
        this.held = dated;
      }
    }
    const running = (taskId: string) =>
      this.held.some((run) => run.taskId === taskId && run.state === "running");
    this.restored = this.held
      .filter((held) => held.state === "waiting")
      .map((held) => ({ id: held.id, taskId: held.taskId, idle: !running(held.taskId) }));
    this.spendRestoredWindows();
    this.watch();
  }

  /**
   * The priorities this line reads are now its home's: a computer that runs work
   * ranks every run as normal until its home's first order names them, so the
   * restart rule runs again with the priorities it names, once.
   */
  prioritiesArrived(): void {
    if (!this.restored) return;
    this.spendRestoredWindows();
    this.restored = undefined;
  }

  /**
   * Any run that could have been first in line before the restart keeps no
   * window. Measured memory and exited programs are not saved, so within a
   * priority that is each task's first waiting run, up to the first of a task
   * that ran nothing, which held nothing and ranked ahead of every later run.
   * Picked among every restored run, even one that started or left since, so a
   * run that only became first after the restart keeps its window.
   */
  private spendRestoredWindows(): void {
    const settled = new Set<number>();
    const tasks = new Set<string>();
    for (const { id, taskId, idle } of this.restored ?? []) {
      const level = this.priorityOf(taskId);
      if (settled.has(level) || tasks.has(taskId)) continue;
      tasks.add(taskId);
      if (idle) settled.add(level);
      const held = this.held.find((other) => other.id === id);
      if (held?.state !== "waiting") continue;
      // markFront keeps the front's window as now less its start, so the front's start moves instead.
      if (this.front?.id === held.id) this.front = { id: held.id, since: -Infinity };
      else this.used.set(held.id, Infinity);
    }
    this.markFront();
  }

  get active(): boolean {
    return this.held.length > 0;
  }

  forTask(taskId: string): TaskLoad {
    return {
      claim: (input, hold) => this.claims.claim(taskId, input, hold),
      receipt: (input, permitted) => this.runCalls.receipt(taskId, input, permitted),
      read: () => ({ runs: this.snapshot().runs.filter((run) => run.taskId === taskId) }),
      groups: () => {
        this.check();
        return this.held
          .filter((held) => held.taskId === taskId)
          .map((held) => ({ id: held.id, state: held.state, pid: held.pid }));
      },
      cancel: (hold) => this.runCalls.cancel(taskId, hold),
      peak: (caller) => this.runCalls.peak(taskId, caller),
    };
  }

  /**
   * A waiting run's GitHub machine started first, so it leaves the order while
   * keeping its place. False when the line already started it, or it left.
   */
  handOver(id: string): boolean {
    if (!this.held.some((held) => held.id === id && held.state === "waiting")) return false;
    this.onGithub.set(id, { since: this.wallNow() });
    this.changedByGithub();
    return true;
  }

  /** The GitHub result of a handed-over run is ready for its wrapper's claim. */
  githubDone(id: string): void {
    const github = this.onGithub.get(id);
    if (!github) return;
    github.done = true;
    this.changedByGithub();
  }

  /** GitHub could not finish the run, so it takes its old place in the order again. */
  takeBack(id: string): void {
    if (this.onGithub.delete(id)) this.changedByGithub();
  }

  private changedByGithub(): void {
    this.reconsider();
    // A held claim answers on this: its run's order may be the same without it.
    this.notify();
    this.options.changed?.();
  }

  /** Reuses the sampler's completed reading and metadata; never starts another CPU window. */
  observe(
    observation: ResourceObservation,
    processes: ProcessReading[] | null,
    started = this.now(),
    _window?: ProcessWindow,
    cpuWindow?: CpuWindow,
  ): void {
    if (this.stopped || this.failure) return;
    // A repeated endpoint is not a new interval. Never let an old lifetime or
    // out-of-order reply replace current capacity or advance startup coverage.
    if (cpuWindow) {
      if (
        !Number.isFinite(cpuWindow.start) ||
        !Number.isFinite(cpuWindow.end) ||
        cpuWindow.start >= cpuWindow.end ||
        cpuWindow.end > this.now() ||
        (observation.status === "sampled" &&
          cpuWindow.end - cpuWindow.start !== observation.sampleMs)
      )
        return;
      if (cpuWindow.epoch !== observation.epoch || this.retiredEpochs.has(cpuWindow.epoch)) return;
      if (this.cpuEpoch !== cpuWindow.epoch) {
        if (this.cpuEpoch) {
          this.retiredEpochs.add(this.cpuEpoch);
          this.covered.clear();
          for (const id of this.verified.keys()) this.verified.set(id, this.now());
        }
        this.cpuEpoch = cpuWindow.epoch;
        this.cpuEnd = -Infinity;
        this.cpuSequence = -Infinity;
      }
      if (observation.sequence <= this.cpuSequence || cpuWindow.end <= this.cpuEnd) return;
      this.cpuEnd = cpuWindow.end;
      this.cpuSequence = observation.sequence;
    }
    this.latest = { observation, at: cpuWindow ? Math.min(started, cpuWindow.end) : started };
    // An unreadable table leaves no older one to verify callers by.
    this.table = processes ? { rows: processes, at: this.latest.at } : undefined;
    try {
      if (processes) {
        const byPid = new Map(processes.map((row) => [row.pid, row]));
        // A group whose every process has exited holds only zombies a parent outside it has
        // not reaped: nothing in it runs, so it has ended, however long that parent lives (#1139).
        const living = new Map<number, number>();
        for (const row of processes)
          if (!row.exited) living.set(row.group, (living.get(row.group) ?? 0) + 1);
        const tableAt = this.latest.at;
        const predates = (held: Held) => (this.asked.get(held.id) ?? -Infinity) > tableAt;
        this.commit(
          this.held.filter((held) => {
            if (predates(held)) return true;
            if (!living.has(held.pid)) return false;
            const leader = byPid.get(held.pid);
            // A reused group identifier is not the group this caller registered.
            return !leader || leader.group !== held.pid || leader.started === held.started;
          }),
        );
        // A waiter whose caller ended would start a run nobody reads (INF-2570).
        const orphaned = this.held.filter((held) => callerGone(held, byPid));
        for (const held of orphaned) this.left.set(`${held.pid}:${held.started}`, CALLER_GONE);
        if (orphaned.length)
          this.commit(
            this.held.filter((held) => !orphaned.includes(held)),
            "its caller ended",
          );
        // A caller born after this table was read is not in it, but its run is held.
        for (const pid of this.commands.keys())
          if (!byPid.has(pid) && !this.held.some((held) => held.pid === pid))
            this.commands.delete(pid);
        for (const key of this.left.keys())
          if (!byPid.has(Number(key.slice(0, key.indexOf(":"))))) this.left.delete(key);
        this.exited = new Map(
          this.held
            .filter((held) => !predates(held) && programExited(held, byPid))
            .map((held) => [held.id, living.get(held.pid) ?? 0]),
        );
        // Windows starts no receipt worker, so its runs' launches come from the table.
        if (this.jobs())
          this.runCalls.tableLaunches(
            processes,
            (held) =>
              this.startTold.get(held.id) ??
              (this.restoredRunning.has(held.id) ? held.admitted : undefined),
          );
      }
      if (cpuWindow && observation.status === "sampled") {
        for (const held of this.held) {
          const verifiedAt = this.verified.get(held.id);
          if (held.launch && verifiedAt !== undefined && cpuWindow.start > verifiedAt)
            this.covered.add(held.id);
        }
      }
      this.measuredMemory.clear();
      this.leftMemory = 0;
      this.memoryMeasured = !!processes && observation.status === "sampled";
      if (processes && observation.status === "sampled") {
        const owners = new Map(
          processes.flatMap((row) => {
            const held = this.held.find((held) => held.pid === row.group);
            return held ? [[row.pid, held.id] as const] : [];
          }),
        );
        // Resident memory is a reading of this table alone; processor use needs a window.
        const programs = this.programs.read(processes, this.held, this.latest.at);
        const counted = new Map<string, ProcessReading[]>();
        // What each run works with, shared programs included, so its peak sizes a run of its own.
        const whole = new Map<string, ProcessReading[]>();
        const left: ProcessReading[] = [];
        const add = (to: Map<string, ProcessReading[]>, id: string, row: ProcessReading) => {
          const rows = to.get(id);
          if (rows) rows.push(row);
          else to.set(id, [row]);
        };
        for (const row of processes) {
          const runs = programs.get(row.pid);
          if (!runs) continue;
          if (runs[0]) add(counted, runs[0], row);
          else left.push(row);
          for (const id of runs) add(whole, id, row);
        }
        for (const [id, rows] of counted) this.measuredMemory.set(id, memoryOf(rows));
        this.leftMemory = memoryOf(left);
        this.measureProcessors(processes, programs, this.latest.at);
        this.measureQuiet(processes, owners, this.latest.at);
        for (const held of this.held) {
          const bytes = this.measuredMemory.get(held.id);
          if (held.state !== "running" || this.uncollected.has(held.id) || bytes === undefined)
            continue;
          const peak = this.peaks.get(held.id) ?? { bytes: 0, readings: 0, reads: [] };
          peak.bytes = Math.max(peak.bytes, memoryOf(whole.get(held.id) ?? []));
          peak.readings++;
          addReading(peak.reads, bytes);
          this.peaks.set(held.id, peak);
        }
        this.raiseReserves();
      }
      for (const held of this.held) {
        if (!this.exited.has(held.id) || this.journaledExits.has(held.id)) continue;
        this.journaledExits.add(held.id);
        this.journal({
          event: "exited",
          taskId: held.taskId,
          hold: held.id,
          demand: held.demand,
          residentBytes: this.measuredMemory.get(held.id) ?? 0,
          ...this.peakOf(held),
          why: "its program exited; the reservation drops to what its processes use",
        });
      }
      this.admit();
    } catch (error) {
      // A failed declaration store must not turn the independent Use reading unknown.
      this.failure = error;
    }
    // A reading can change a waiting run's reason without changing the saved line.
    this.notify();
  }

  /** Adds the processor time each running hold's programs spent since the last measured table. */
  private measureProcessors(
    processes: ProcessReading[],
    programs: ReadonlyMap<number, string[]>,
    at: number,
  ): void {
    const last = this.lastCpu;
    const ms = new Map<string, number>();
    const cpuMs = new Map<string, number>();
    for (const row of processes) {
      if (row.cpuMs === undefined) continue;
      const key = `${row.pid}:${row.started}`;
      ms.set(key, row.cpuMs);
      const spent = Math.max(0, row.cpuMs - (last?.ms.get(key) ?? 0));
      for (const id of programs.get(row.pid) ?? []) cpuMs.set(id, (cpuMs.get(id) ?? 0) + spent);
    }
    this.lastCpu = { at, ms };
    if (!last || at <= last.at) return;
    for (const held of this.held) {
      const spent = cpuMs.get(held.id);
      if (held.state !== "running" || spent === undefined) continue;
      const before = this.spent.get(held.id) ?? { cpuMs: 0, overMs: 0 };
      this.spent.set(held.id, {
        cpuMs: before.cpuMs + spent,
        overMs: before.overMs + at - last.at,
      });
    }
  }

  /**
   * A run using more memory than the line reserves for it, by its record or its
   * request, reserves its whole request from then on, or what it uses with the
   * margin where that is more. A reservation never comes back down while its run
   * goes on: a run between two peaks needs its memory again (INA-42, the
   * captain's choice over following a run's use).
   */
  private raiseReserves(): void {
    const raised = new Map<string, LoadDemand>();
    for (const held of this.held) {
      const bytes = this.measuredMemory.get(held.id) ?? 0;
      const reserve = reserveOf(held);
      if (held.state !== "running" || this.exited.has(held.id) || bytes <= reserve.memoryBytes)
        continue;
      raised.set(held.id, {
        cpu: reserve.cpu,
        memoryBytes: Math.max(held.demand.memoryBytes, withMargin(bytes)),
      });
    }
    if (!raised.size) return;
    this.commit(
      this.held.map((held): Held => {
        const reserve = raised.get(held.id);
        return reserve ? { ...held, reserve } : held;
      }),
    );
    for (const held of this.held)
      if (raised.has(held.id))
        this.journal({
          event: "raise",
          taskId: held.taskId,
          hold: held.id,
          demand: held.demand,
          ...moved(held.demand, held.reserve),
          residentBytes: this.measuredMemory.get(held.id) ?? 0,
        });
  }

  /** What the line reserves for a waiting run if it starts now: never more than any run can get, or it could not start. */
  private askOf(held: Held, command: string | undefined): LoadDemand {
    const { cpu, memoryBytes } = this.records.reserve(command, held.demand);
    const most = this.empty();
    if (!most) return held.demand;
    return {
      cpu,
      memoryBytes: Math.min(
        memoryBytes,
        Math.max(held.demand.memoryBytes, this.most() ?? most.memoryBytes),
      ),
    };
  }

  /** Moves each running hold's quiet stretch on by one process table (`nextQuietStretch`). */
  private measureQuiet(processes: ProcessReading[], owners: Map<number, string>, at: number): void {
    const groups = new Map<string, ProcessReading[]>();
    for (const row of processes) {
      const id = owners.get(row.pid);
      if (id) groups.set(id, [...(groups.get(id) ?? []), row]);
    }
    const live = new Set<string>();
    for (const held of this.held) {
      if (held.state !== "running" || this.exited.has(held.id)) continue;
      const next = nextQuietStretch(this.quiet.get(held.id), groups.get(held.id) ?? [], at);
      if (!next) continue;
      live.add(held.id);
      this.quiet.set(held.id, next);
    }
    for (const id of this.quiet.keys()) if (!live.has(id)) this.quiet.delete(id);
  }

  /** The home may refresh recorded overrides without collecting another resource sample. */
  reconsider(): void {
    if (this.stopped || this.failure) return;
    try {
      this.admit();
    } catch (error) {
      this.failure = error;
    }
    this.notify();
  }

  /** A disk reading (`lineDiskOf`) for the disk hold (`DiskHold`); running runs go on. */
  observeDisk(reading: LineDisk): void {
    this.disk.observe(reading, this.now());
    if (this.held.length) this.reconsider();
  }

  /** Live declared command groups, including ones awaiting admission; no resource sampling. */
  taskIds(): string[] {
    return [...new Set(this.held.map((held) => held.taskId))];
  }

  snapshot(): LoadSnapshot {
    this.check();
    const wall = this.wallNow();
    // A wall clock set back reads as no wait yet, never a negative one.
    const elapsed = (at: number) => Math.max(0, Math.floor(wall - at));
    const age = (held: Held) => (held.joined === undefined ? {} : { ageMs: elapsed(held.joined) });
    const unavailable = this.capacity();
    const memory = this.observation()?.value.memory;
    const priorities = this.priorities();
    const holdings = this.holdings();
    const order = this.ordered(priorities, holdings);
    const place = new Map(order.map((held, index) => [held.id, index]));
    const level = (held: Held) => {
      const priority = priorities.get(held.taskId) ?? NORMAL_PRIORITY;
      return priority === NORMAL_PRIORITY ? {} : { priority };
    };
    const diskOf = (held: Held) => {
      const free = this.diskHeld.get(held.id);
      return free === undefined ? {} : { diskFreeBytes: free };
    };
    return {
      runs: this.held.map((held): LoadRun => {
        const quiet = this.quiet.get(held.id);
        if (held.state === "running") {
          const left = this.exited.get(held.id);
          return {
            id: held.id,
            taskId: held.taskId,
            demand: held.demand,
            state: held.state,
            ahead: 0,
            ...moved(held.demand, held.reserve),
            ...level(held),
            ...age(held),
            ...(held.admitted === undefined ? {} : { runningMs: elapsed(held.admitted) }),
            ...(quiet?.worked ? { quietMs: Math.floor(quiet.at - quiet.since) } : {}),
            ...(left ? { processesLeft: left } : {}),
          };
        }
        const github = this.onGithub.get(held.id);
        if (github)
          return {
            id: held.id,
            taskId: held.taskId,
            demand: held.demand,
            state: held.state,
            ahead: 0,
            onGithub: {
              sinceMs: elapsed(github.since),
              ...(github.done ? { done: github.done } : {}),
            },
            ...age(held),
          };
        // Not in line until its wrapper asks again, so no run behind it counts it.
        if (this.uncollected.has(held.id))
          return {
            id: held.id,
            taskId: held.taskId,
            demand: held.demand,
            state: held.state,
            ahead: order.filter((other) => this.ranksBefore(other, held, priorities, holdings))
              .length,
            ...level(held),
            reason: "unavailable",
            ...age(held),
          };
        const ahead = place.get(held.id) ?? 0;
        const reason =
          memory && pressureBlocksAdmission(memory)
            ? "pressure"
            : unavailable === null
              ? "unavailable"
              : ahead > 0
                ? "line"
                : "capacity";
        return {
          id: held.id,
          taskId: held.taskId,
          demand: held.demand,
          state: held.state,
          ahead,
          ...level(held),
          reason,
          ...(reason === "capacity" && this.room?.id === held.id
            ? { ...moved(held.demand, this.room.reserve), free: this.room.free }
            : {}),
          ...diskOf(held),
          ...age(held),
        };
      }),
      ...this.crewReading(),
    };
  }

  private crewReading(): Pick<LoadSnapshot, "crew"> {
    const crew = this.options.crew?.();
    return crew ? { crew } : {};
  }

  /** Stop observing only. Existing groups and their saved holds are untouched. */
  dispose(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const release of this.roots.values()) release();
    this.roots.clear();
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** The table for a claim. Its run's command is read with it, because the pass that compares the run cannot wait for a file. */
  private async rowsFor(pid: number): Promise<ProcessReading[] | null> {
    if (!this.options.command) return this.tableWith(pid);
    const [rows, command] = await Promise.all([
      this.tableWith(pid),
      this.options.command(pid),
      this.records.loaded,
    ]);
    this.commands.set(pid, command);
    return rows;
  }

  /**
   * The sampler's table when it is fresh and lists the caller; otherwise a
   * new listing, as for a wrapper born after the sampler's last reading.
   */
  private async tableWith(pid: number): Promise<ProcessReading[] | null> {
    const table = this.table;
    const age = table ? this.now() - table.at : Number.NaN;
    if (
      table &&
      age >= 0 &&
      age <= RESOURCE_MAX_AGE_MS &&
      table.rows.some((row) => row.pid === pid)
    )
      return table.rows;
    return (this.options.processes ?? readProcesses)();
  }

  /** Takes every moving task's runs that no wrapper was told to start out of the line. */
  private leaveForMoves(): void {
    const leaving = this.held.filter(
      (held) => !this.granted.has(held.id) && this.options.moving?.(held.taskId) === true,
    );
    // Only a waiting run keeps its place: an admission no wrapper collected
    // was never started, and leaves as any other uncollected admission does.
    if (leaving.length)
      this.commit(
        this.held.filter((held) => !leaving.includes(held)),
        MOVING_WHY,
        false,
        undefined,
        new Set(leaving.filter((held) => held.state === "waiting").map((held) => held.id)),
      );
  }

  /**
   * Places the home gives back to this line after their task's move ended
   * with the task here (docs/heavy-runs.md, "A task that moves"): each waits
   * `MOVED_PLACE_MS` for the task's next claim with the same processors and
   * memory, which rejoins ahead of every run that joined after the first
   * join. A run of that task and size already waiting behind that join, a
   * claim that came before its place, takes it at once. Answers the ids the
   * line holds or gave already; one listed again is never given twice, and
   * one the order no longer lists is forgotten.
   */
  takePlaces(places: readonly LoadPlace[]): string[] {
    const listed = new Set(places.map((place) => place.id));
    for (const id of this.placesSeen) if (!listed.has(id)) this.placesSeen.delete(id);
    const fresh = places.filter((place) => !this.placesSeen.has(place.id));
    if (fresh.length === 0) return [...listed];
    const now = this.now();
    const wall = this.wallNow();
    let next = this.held;
    for (const place of fresh) {
      this.placesSeen.add(place.id);
      const joined = Math.max(0, wall - place.waitedMs);
      const since = place.windowUsedMs === undefined ? undefined : now - place.windowUsedMs;
      const rejoined = rejoinBehind(
        next,
        { ...place, joined },
        (held) => !this.granted.has(held.id),
      );
      next = rejoined.next;
      if (rejoined.taken && since !== undefined) this.used.set(rejoined.taken.id, now - since);
      if (!rejoined.taken)
        this.kept.push({
          taskId: place.taskId,
          demand: place.demand,
          joined,
          ...(since === undefined ? {} : { since }),
          until: now + MOVED_PLACE_MS,
        });
    }
    if (next !== this.held) {
      try {
        this.commit(next);
        this.admit();
      } catch (error) {
        this.failure = error;
      }
      this.notify();
    }
    return [...listed];
  }

  /** Takes the oldest place kept for this task and declaration, in memory or saved (`RestartPlaces`). */
  private keptPlace(
    taskId: string,
    demand: LoadDemand,
  ): { joined?: number; since?: number } | undefined {
    const now = this.now();
    this.kept = this.kept.filter((place) => place.until > now);
    const matching = this.kept.filter(
      (place) =>
        place.taskId === taskId &&
        place.demand.cpu === demand.cpu &&
        place.demand.memoryBytes === demand.memoryBytes,
    );
    const place = matching.sort((a, b) => (a.joined ?? Infinity) - (b.joined ?? Infinity))[0];
    const away = this.away.oldest(taskId, demand, this.wallNow());
    if (away && (place?.joined === undefined || away.joined < place.joined)) {
      this.away.take(away);
      return {
        joined: away.joined,
        ...(away.windowUsedMs === undefined ? {} : { since: now - away.windowUsedMs }),
      };
    }
    if (place) this.kept = this.kept.filter((each) => each !== place);
    return place;
  }

  /**
   * Saves the place of each hold in `leaving` an app restart ended, unless a run
   * that asked before the line saw its group end takes it at once (`rejoinBehind`).
   */
  private keepRestartPlaces(next: Held[], leaving: readonly Held[]): Held[] {
    const wall = this.wallNow();
    for (const held of leaving) {
      const place = {
        hold: held.id,
        taskId: held.taskId,
        demand: held.demand,
        joined: held.joined ?? wall,
      };
      const windowUsedMs = this.windowUsed(held);
      const free = (other: Held) => !this.granted.has(other.id) && !this.unclaimed.has(other.id);
      const rejoined = rejoinBehind(next, place, free);
      next = rejoined.next;
      if (!rejoined.taken)
        this.away.add({ ...place, ...(windowUsedMs === undefined ? {} : { windowUsedMs }) }, wall);
      else if (windowUsedMs !== undefined) this.used.set(rejoined.taken.id, windowUsedMs);
    }
    return next;
  }

  /** The passing-window time a waiting run used; a window a restart spent reads as used up. */
  private windowUsed(held: Held): number | undefined {
    const used =
      this.front?.id === held.id ? this.now() - this.front.since : this.used.get(held.id);
    return used === undefined ? undefined : Math.min(Math.max(0, used), PASSING_WINDOW_MS);
  }

  private runOf(id: string): LoadRun {
    const run = this.snapshot().runs.find((run) => run.id === id);
    if (!run) throw new Error("The requesting process group has ended.");
    // Admission age belongs to observation; a claim can withhold admission from a hold the line already runs.
    const { runningMs: _runningMs, quietMs: _quietMs, ...claim } = run;
    return claim;
  }

  private observation():
    | { value: Extract<ResourceObservation, { status: "sampled" }>; ageMs: number }
    | undefined {
    if (!this.latest) return undefined;
    const age = this.now() - this.latest.at;
    const { observation } = this.latest;
    return age >= 0 && age <= RESOURCE_MAX_AGE_MS && observation.status === "sampled"
      ? { value: observation, ageMs: age }
      : undefined;
  }

  /**
   * The most memory one run can ever get here: installed less the margin, from a
   * fresh reading, and never past the crew's ceiling where there is one.
   */
  private most(): number | undefined {
    const installed = this.empty()?.memoryBytes;
    const ceiling = this.options.crewCeiling?.();
    return installed === undefined || ceiling === undefined
      ? installed
      : Math.min(installed, ceiling);
  }

  /** What one run gets here with nothing else running, from a fresh reading. */
  private empty(): LoadDemand | undefined {
    const observation = this.observation()?.value;
    return observation
      ? emptyCapacity(observation.cpu.logicalCpus, observation.memory.totalBytes)
      : undefined;
  }

  /**
   * Memory counted as used less the measured resident memory of every run's programs, from
   * a fresh reading with a process table. Without the table a run's own memory cannot
   * be told from memory outside it, so there is no figure. A daemon whose run has left the
   * line stays out too: handing it back as growth would credit it to the runs still going.
   */
  private outsideUsed(): number | undefined {
    const current = this.observation();
    // A baseline taken before Linux's figures arrive would keep the WSL machine's cache as used.
    if (!current || !this.memoryMeasured || awaitsLinux(current.value.memory)) return undefined;
    const used = memoryUsedBytes(current.value.memory);
    if (used === undefined) return undefined;
    let resident = this.leftMemory;
    for (const bytes of this.measuredMemory.values()) resident += bytes;
    return used - resident;
  }

  private capacity(): LoadDemand | null {
    const current = this.observation();
    if (!current) return null;
    const { value: observation, ageMs } = current;
    if (pressureBlocksAdmission(observation.memory)) return null;
    return resourceCapacity({
      status: "fresh",
      observation,
      ageMs,
      memoryUsedBytes: memoryUsedBytes(observation.memory),
    });
  }

  private admit(): void {
    this.check();
    this.lapseUncollected();
    const most = this.most();
    if (most !== undefined) {
      // Saved before refusals existed, or claimed without a fresh reading: it can never start.
      const never = this.held.filter(
        (held) =>
          held.state === "waiting" &&
          held.demand.memoryBytes > most &&
          !this.options.overridden?.(held.taskId),
      );
      if (never.length)
        this.commit(
          this.held.filter((held) => !never.includes(held)),
          // i18n-exempt: a journal line for reading later, never shown in the window
          "it declares more memory than this computer can ever give one run",
          false,
          "refused",
        );
    }
    this.leaveForMoves();
    this.markFront();
    const remaining = this.capacity();
    const outside = this.outsideUsed();
    let running = 0;
    // What the running runs hold together, each the larger of its reservation and its use.
    let reserved = 0;
    // The most any one running run was lowered below its request. A run that needs more than
    // its record takes its whole request back at once, so a start always leaves that much
    // free; past one, the margin and the crew's ceiling carry the rest.
    let lowered = 0;
    if (remaining) {
      const unused = new Map<string, number>();
      for (const held of this.held) {
        if (held.state !== "running") continue;
        // Its program has exited: what its surviving processes use is already in
        // the reading, so nothing more is reserved and it no longer counts as admitted.
        if (this.exited.has(held.id)) continue;
        running++;
        // Aggregate idle already excludes all real use. Only starts not yet
        // covered by a complete post-verification interval retain a CPU charge.
        const reserve = reserveOf(held);
        if (!this.covered.has(held.id)) remaining.cpu -= reserve.cpu;
        // The memory reading already lacks a running group's resident memory: add
        // it back, then reserve the larger of reserved and resident once (INF-2165).
        // An unmeasured group keeps its reservation with nothing added back.
        const resident = this.measuredMemory.get(held.id) ?? 0;
        remaining.memoryBytes += resident - Math.max(reserve.memoryBytes, resident);
        reserved += Math.max(reserve.memoryBytes, resident);
        lowered = Math.max(lowered, held.demand.memoryBytes - reserve.memoryBytes);
        unused.set(held.id, Math.max(0, reserve.memoryBytes - resident));
      }
      // Memory a run uses outside its group, such as a model server's or GPU-only buffers,
      // is in the reading but not in its resident memory, so the line above charged it
      // once as used and again inside the reservation (INF-7518). Growth in that outside
      // memory since a run's admission is credited back up to its unused reservation,
      // newest run first, so no growth is credited twice and none from before its start.
      if (outside !== undefined) {
        let credited = 0;
        for (const [id, baseline] of [...this.baselines].reverse()) {
          const credit = Math.min(unused.get(id) ?? 0, Math.max(0, outside - baseline - credited));
          credited += credit;
        }
        remaining.memoryBytes += credited;
      }
      // Every run's programs are the crew's, so together they never pass its ceiling.
      const ceiling = this.options.crewCeiling?.();
      if (ceiling !== undefined)
        remaining.memoryBytes = Math.min(remaining.memoryBytes, ceiling - reserved);
    }
    // With nothing running, the front run's memory ask is judged against installed
    // memory less the same margin, not today's free reading (INF-2165 direction A).
    // Pressure and a fresh reading still gate it through capacity().
    const installed = most ?? 0;
    let front: string | undefined;
    let frontPassing = false;
    let blocked: string | undefined;
    let room: typeof this.room;
    const entries: Omit<LoadJournalEntry, "at">[] = [];
    const pressure = this.observation()?.value.memory.memoryPressure;
    const priorities = this.priorities();
    // Counted on as this pass starts runs: only a task holding no more than the front's passes it.
    const holdings = this.holdings();
    const order = this.ordered(priorities, holdings);
    let frontPriority = NORMAL_PRIORITY;
    let frontTask = "";
    const compared = (kept: number): LoadDemand | null =>
      remaining === null
        ? null
        : running === 0
          ? { cpu: round(remaining.cpu), memoryBytes: installed }
          : { cpu: round(remaining.cpu), memoryBytes: Math.floor(remaining.memoryBytes - kept) };
    const started = new Map<string, Pick<Held, "admitted" | "reserve" | "command">>();
    const diskHeld = new Map<string, number>();
    const disk = this.disk.pass(this.now(), this.held);
    // Most urgent first, then least held, then in the order they joined; a running run is never in this order.
    for (const held of order) {
      const priority = priorities.get(held.taskId) ?? NORMAL_PRIORITY;
      const overridden = this.options.overridden?.(held.taskId) === true;
      // A disk-held run keeps its place, holds back no other run and starts in this order once its disk is free.
      const diskFreeBytes = overridden ? undefined : disk.held(held.taskId);
      if (diskFreeBytes !== undefined) {
        diskHeld.set(held.id, diskFreeBytes);
        if (!this.diskHeld.has(held.id))
          entries.push({ event: "blocked", taskId: held.taskId, hold: held.id, diskFreeBytes });
        continue;
      }
      const command = this.commands.get(held.pid);
      const ask = this.askOf(held, command);
      const kept = Math.max(lowered, held.demand.memoryBytes - ask.memoryBytes);
      const measured =
        remaining !== null &&
        running > 0 &&
        ask.cpu <= remaining.cpu &&
        ask.memoryBytes + kept <= remaining.memoryBytes;
      // Behind a blocked front only measured room counts: the lone-run rule is the front's.
      // Only a run of the front's own priority, whose task holds no more, passes it.
      const fits =
        remaining !== null &&
        (front !== undefined
          ? frontPassing &&
            measured &&
            priority === frontPriority &&
            (holdings.get(held.taskId) ?? 0) <= (holdings.get(frontTask) ?? 0)
          : running === 0
            ? held.demand.memoryBytes <= installed
            : measured);
      const entry = {
        taskId: held.taskId,
        hold: held.id,
        demand: held.demand,
        ...moved(held.demand, ask),
        ...(priority === NORMAL_PRIORITY ? {} : { priority }),
        capacity: compared(kept),
        ...(pressure ? { pressure } : {}),
        running,
      };
      if (!overridden && !fits) {
        if (front === undefined) {
          front = held.id;
          frontPriority = priority;
          frontTask = held.taskId;
          // A run that becomes first in this pass, because the first started, has the
          // window time it used before a more urgent run put it back, or none.
          frontPassing =
            this.front?.id === held.id
              ? this.now() - this.front.since < PASSING_WINDOW_MS
              : (this.used.get(held.id) ?? 0) < PASSING_WINDOW_MS;
          const passingRule: "window" | "closed" = frontPassing ? "window" : "closed";
          // Uncovered startup charges can push the room below zero; none is free then.
          if (entry.capacity)
            room = {
              id: held.id,
              reserve: ask,
              free: {
                cpu: Math.max(0, entry.capacity.cpu),
                memoryBytes: Math.max(0, entry.capacity.memoryBytes),
              },
            };
          // One line per new front, reason or passing rule, not one per two-second pass.
          blocked = `${held.id}:${entry.capacity === null ? (pressure ?? "unread") : `capacity:${passingRule}`}`;
          if (blocked !== this.blocked)
            entries.push({
              ...entry,
              event: "blocked",
              ...(entry.capacity !== null ? { passing: passingRule } : {}),
            });
        }
        continue;
      }
      entries.push({
        ...entry,
        event: "admit",
        basis: !fits ? "override" : running === 0 ? "installed" : "capacity",
        ...(fits && front !== undefined ? { passed: front } : {}),
      });
      if (remaining) {
        remaining.cpu -= ask.cpu;
        remaining.memoryBytes -= ask.memoryBytes;
      }
      lowered = kept;
      holdings.set(held.taskId, (holdings.get(held.taskId) ?? 0) + held.demand.memoryBytes);
      running++;
      disk.start(held.taskId);
      started.set(held.id, {
        admitted: this.wallNow(),
        reserve: ask,
        ...(command ? { command } : {}),
      });
    }
    this.commit(
      this.held.map((held): Held => {
        const start = started.get(held.id);
        return start ? { ...held, state: "running", ...start } : held;
      }),
    );
    const now = this.now();
    for (const held of this.held) {
      if (held.state !== "running") continue;
      if (outside !== undefined && !this.baselines.has(held.id))
        this.baselines.set(held.id, outside);
      if (!this.granted.has(held.id) && !this.admittedAt.has(held.id))
        this.admittedAt.set(held.id, now);
    }
    this.markFront();
    this.blocked = blocked;
    this.diskHeld = diskHeld;
    this.room = room;
    for (const entry of entries) this.journal(entry);
  }

  /**
   * Running holds no verified claim collected within `UNCOLLECTED_MS` go back to
   * waiting in their place, so they reserve nothing. Only a granted hold's wrapper
   * may have been told to start, so no run that may be running is taken out.
   */
  private lapseUncollected(): void {
    const now = this.now();
    const lapsed = this.held.filter((held) => {
      const at = this.admittedAt.get(held.id);
      return (
        held.state === "running" &&
        !this.granted.has(held.id) &&
        at !== undefined &&
        now - at >= UNCOLLECTED_MS
      );
    });
    if (!lapsed.length) return;
    this.commit(
      this.held.map((held): Held => {
        if (!lapsed.includes(held)) return held;
        const { admitted: _admitted, reserve: _reserve, command: _command, ...waiting } = held;
        return { ...waiting, state: "waiting" };
      }),
    );
    for (const held of lapsed) {
      this.admittedAt.delete(held.id);
      this.uncollected.add(held.id);
      this.peaks.delete(held.id);
      this.spent.delete(held.id);
      this.exited.delete(held.id);
      this.journaledExits.delete(held.id);
      this.baselines.delete(held.id);
      this.journal({
        event: "lapse",
        taskId: held.taskId,
        hold: held.id,
        demand: held.demand,
        // i18n-exempt: a journal line for reading later, never shown in the window
        why: "no claim collected its admission, so it reserves nothing and waits in its place for its wrapper's next verified claim",
      });
    }
  }

  /**
   * A run that became first in line starts its passing window now, less any
   * window time it used before a more urgent run put it back; a first run put
   * back keeps the time it used until it is first again, starts or leaves.
   */
  private markFront(): void {
    const order = this.ordered();
    const waiting = new Set(order.map((held) => held.id));
    for (const id of this.used.keys()) if (!waiting.has(id)) this.used.delete(id);
    const first = order[0];
    if (first?.id === this.front?.id) return;
    const now = this.now();
    if (this.front && waiting.has(this.front.id))
      this.used.set(this.front.id, now - this.front.since);
    if (!first) {
      this.front = undefined;
      return;
    }
    this.front = { id: first.id, since: now - (this.used.get(first.id) ?? 0) };
    this.used.delete(first.id);
  }

  /** What each task's running runs hold (`taskHoldings`). */
  private holdings(): Map<string, number> {
    return taskHoldings(this.held, this.exited, this.peaks);
  }

  /** Each held task's priority, read once for one pass. */
  private priorities(): Map<string, number> {
    const priorities = new Map<string, number>();
    for (const held of this.held)
      if (!priorities.has(held.taskId)) priorities.set(held.taskId, this.priorityOf(held.taskId));
    return priorities;
  }

  private priorityOf(taskId: string): number {
    return loadPriority(this.options.priority?.(taskId));
  }

  /** The waiting runs in line, in the order they may start (`compareInLine`). */
  private ordered(priorities = this.priorities(), holdings = this.holdings()): Held[] {
    return this.held
      .filter(
        (held) =>
          held.state === "waiting" && !this.uncollected.has(held.id) && !this.onGithub.has(held.id),
      )
      .map((held, index) => ({
        held,
        index,
        priority: priorities.get(held.taskId) ?? NORMAL_PRIORITY,
        holding: holdings.get(held.taskId) ?? 0,
      }))
      .sort(compareInLine)
      .map(({ held }) => held);
  }

  /** Whether `a` starts ahead of `b` in `ordered`'s order. */
  private ranksBefore(
    a: Held,
    b: Held,
    priorities = this.priorities(),
    holdings = this.holdings(),
  ): boolean {
    const ranked = (run: Held): InLine => ({
      priority: priorities.get(run.taskId) ?? this.priorityOf(run.taskId),
      holding: holdings.get(run.taskId) ?? 0,
      index: this.held.indexOf(run),
    });
    return compareInLine(ranked(a), ranked(b)) < 0;
  }

  /**
   * `keep` holds a leaving waiter's place for `KEPT_PLACE_MS`: only a run whose
   * group or caller ended keeps one, never one that leaves for a move or can never fit.
   * A waiter restored at boot that no claim since verified keeps a saved place
   * instead (`keepRestartPlaces`), even if admitted uncollected before its group's end was seen.
   * `moving` names waiting runs that leave for their task's move: the home keeps
   * their place until the move ends, so each ended record carries it (`place`).
   */
  private commit(
    next: Held[],
    why = "its process group ended",
    keep = true,
    ending?: LoadEnding,
    moving?: ReadonlySet<string>,
  ): void {
    if (JSON.stringify(next) === JSON.stringify(this.held)) return;
    const now = this.now();
    this.kept = this.kept.filter((place) => place.until > now);
    const restarted = this.held.filter(
      (held) =>
        keep &&
        this.unclaimed.has(held.id) &&
        !this.granted.has(held.id) &&
        !this.cancelling.has(held.id) &&
        !moving?.has(held.id) &&
        !next.some((row) => row.id === held.id),
    );
    // Saved before the holds, so a quit between the writes loses no place (`RestartPlaces.add`).
    if (restarted.length) next = this.keepRestartPlaces(next, restarted);
    // Persist before a caller can receive a grant. A failed write grants nothing.
    mkdirSync(dirname(this.options.stateFile), { recursive: true, mode: 0o700 });
    const temporary = `${this.options.stateFile}.new`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, this.options.stateFile);
    const ended: LineEnded[] = [];
    for (const held of this.held) {
      if (next.some((row) => row.id === held.id)) continue;
      // Read before the bookkeeping below forgets why it left. Only a granted
      // hold's wrapper was told to start; an admission none collected never ran.
      const ran = held.state === "running" && this.granted.has(held.id);
      const how: LoadEnding = this.cancelling.has(held.id)
        ? "cancelled"
        : (ending ?? (this.uncollected.has(held.id) ? "lapsed" : ran ? "released" : "left"));
      this.roots.get(held.id)?.();
      this.roots.delete(held.id);
      this.verified.delete(held.id);
      this.asked.delete(held.id);
      this.granted.delete(held.id);
      this.admittedAt.delete(held.id);
      this.uncollected.delete(held.id);
      this.onGithub.delete(held.id);
      this.covered.delete(held.id);
      this.exited.delete(held.id);
      this.journaledExits.delete(held.id);
      this.baselines.delete(held.id);
      this.unclaimed.delete(held.id);
      const waiter = held.state === "waiting" && !restarted.includes(held);
      if (keep && waiter && !this.cancelling.has(held.id)) {
        const usedBefore = this.used.get(held.id);
        const since =
          this.front?.id === held.id
            ? this.front.since
            : usedBefore === undefined
              ? undefined
              : now - usedBefore;
        this.kept.push({
          taskId: held.taskId,
          demand: held.demand,
          ...(held.joined === undefined ? {} : { joined: held.joined }),
          ...(since === undefined ? {} : { since }),
          until: this.now() + KEPT_PLACE_MS,
        });
      }
      // Whichever pass sees a cancelled run's group end first releases it, and
      // the cancel then finds nothing left to release: the reason stays the cancel.
      const reason = this.cancelling.has(held.id) ? CANCELLED_WHY : why;
      const peak = this.peakOf(held);
      const usedCpu = this.usedCpu(held);
      if (ran && held.command && peak.peakBytes && usedCpu)
        this.records.add(held.command, {
          cpu: usedCpu,
          memoryBytes: peak.peakBytes,
          ...(how === "cancelled" || peak.countedSinceRestart ? { part: true } : {}),
        });
      this.peaks.delete(held.id);
      this.spent.delete(held.id);
      this.restoredRunning.delete(held.id);
      this.startTold.delete(held.id);
      if (held.state === "running")
        this.leftRuns.push({
          id: held.id,
          taskId: held.taskId,
          demand: held.demand,
          readings: peak.readings ?? 0,
          ...(peak.peakBytes === undefined ? {} : { peakBytes: peak.peakBytes }),
          ended: true,
          ...(this.cancelling.get(held.id) ? { cancelled: true as const } : {}),
          ...(held.caller ? { caller: held.caller } : {}),
          until: now + ENDED_KEPT_MS,
        });
      this.journal({
        event: "release",
        taskId: held.taskId,
        hold: held.id,
        demand: held.demand,
        ...moved(held.demand, held.reserve),
        ...peak,
        ...(usedCpu ? { usedCpu } : {}),
        why: held.state === "waiting" ? `it left the line: ${reason}` : reason,
      });
      const record = lineEndedOf(held, how, ran, peak, this.wallNow());
      if (moving?.has(held.id)) {
        const used = this.windowUsed(held);
        record.place = used === undefined ? {} : { windowUsedMs: Math.round(used) };
      }
      ended.push(record);
    }
    this.unkept.add(ended);
    this.leftRuns = this.leftRuns.filter((run) => run.until > now);
    this.held = next;
    for (const held of next) if (!this.roots.has(held.id)) this.track(held);
    this.options.changed?.();
    this.notify();
  }

  /** A hold's peak for its journal entries and ended record, marked when a restart cut its count. */
  private peakOf(held: Held): LinePeak {
    const peak = this.runCalls.peakFields(held);
    return held.state === "running" && this.restoredRunning.has(held.id)
      ? { ...peak, countedSinceRestart: true }
      : peak;
  }

  private usedCpu(held: Held): number | undefined {
    const spent = this.spent.get(held.id);
    return spent?.overMs ? round(spent.cpuMs / spent.overMs) : undefined;
  }

  /** The runs that left this line that no home has kept yet (`EndedRuns.read`). */
  endedRuns(): LoadEndedRun[] {
    return this.unkept.read(this.wallNow());
  }

  /** The home kept these ended runs: they leave this line's list for good. */
  endedKept(ids: readonly string[]): void {
    this.unkept.kept(ids);
  }

  private journal(entry: Omit<LoadJournalEntry, "at">): void {
    const file = this.options.journalFile ?? join(dirname(this.options.stateFile), JOURNAL_FILE);
    appendJournal(file, { at: new Date(this.wallNow()).toISOString(), ...entry });
  }

  private track(held: Held): void {
    this.jobs()?.adopt(held.pid, held.started);
    this.roots.set(held.id, processRoots.addGroup(held.pid, held.taskId, held.started));
  }

  private jobs(): LoadJobs | undefined {
    return this.options.jobs ?? (hostPlatform() === "win32" ? windowsJobs : undefined);
  }

  private watch(): void {
    if (this.timer || this.stopped || !this.active) return;
    const pass = () => {
      try {
        const exists = this.options.groupExists ?? loadGroupExists;
        this.commit(this.held.filter((held) => exists(held.pid)));
        this.admit();
        if (!this.active && this.timer) {
          clearInterval(this.timer);
          this.timer = undefined;
        }
      } catch (error) {
        this.failure = error;
      }
    };
    this.timer = setInterval(
      () => (this.options.step ?? unstepped)("load-line", pass, { tally: true }),
      RESOURCE_REFRESH_MS,
    );
    this.timer.unref();
  }

  private check(): void {
    if (this.stopped) throw new Error("The computer's load line is closed; nothing started.");
    if (this.failure)
      throw new Error("The computer's load holds could not be kept; nothing started.");
  }

  private now(): number {
    return (this.options.now ?? (() => performance.now()))();
  }

  private wallNow(): number {
    return Math.floor((this.options.wallClock ?? Date.now)());
  }
}

/** What the line reserves for a running run: its own from its start, or its declaration where an older app saved none. */
function reserveOf(held: Held): LoadDemand {
  return held.reserve ?? held.demand;
}

/** The reservation, where it is not the declaration a reader already has beside it. */
function moved(demand: LoadDemand, reserve: LoadDemand | undefined): { reserve?: LoadDemand } {
  return !reserve || (reserve.cpu === demand.cpu && reserve.memoryBytes === demand.memoryBytes)
    ? {}
    : { reserve };
}

/**
 * The line of a computer that runs work, which keeps the overrides, moving
 * tasks and task priorities its home sent in the last `inf:computer:load` order and answers that
 * order with its line facts (src/core/helper/run.ts).
 */
export function workLoadLine(
  options: Omit<ConstructorParameters<typeof LoadLine>[0], "overridden" | "moving" | "priority">,
): {
  line: LoadLine;
  answer: (args: unknown) => LoadSnapshot & { ended?: LoadEndedRun[]; placed?: string[] };
} {
  let overrides = new Set<string>();
  let moving = new Set<string>();
  let priorities = new Map<string, number>();
  const line = new LoadLine({
    ...options,
    overridden: (taskId) => overrides.has(taskId),
    moving: (taskId) => moving.has(taskId),
    priority: (taskId) => priorities.get(taskId),
  });
  return {
    line,
    answer: (args) => {
      const [request] = loadOrders[LOAD_ORDER].request.parse(args);
      overrides = new Set(request.overrides);
      // A home without the moving list sends none: nothing moves off here for it.
      moving = new Set(request.moving);
      // A home without priorities sends none: every task here reads as normal.
      priorities = new Map(Object.entries(request.priorities ?? {}));
      line.prioritiesArrived();
      // A home that keeps ended runs always sends endedKept, even empty; an older
      // home sends none and gets none, so they wait for a home that keeps them
      // instead of riding every two-second answer to it.
      if (request.endedKept) line.endedKept(request.endedKept);
      // After the moving list: a place comes only once its task's move ended.
      const placed = request.places ? line.takePlaces(request.places) : undefined;
      line.reconsider();
      return {
        ...line.snapshot(),
        ...(request.endedKept ? { ended: line.endedRuns() } : {}),
        ...(placed ? { placed } : {}),
      };
    },
  };
}
