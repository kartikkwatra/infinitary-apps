import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  LOAD_ORDER,
  type LoadDemand,
  type LoadEndedRun,
  type LoadEnding,
  type LoadPlace,
  type LoadRun,
  type LoadSnapshot,
  type LoadStopped,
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
import { appGroupsOf, type GroupOwners, NEVER_A_TASKS_WHY, neverATasks } from "./groupOwners";
import { DiskHold, type LineDisk } from "./lineDisk";
import {
  CALLER_GONE,
  CLAIM_HOLD_MS,
  type ClaimHold,
  type LoadClaim,
  type LoadClaimAnswer,
  LoadClaims,
  type LoadLarge,
  type LoadListener,
  MOVING_KEEPS_PLACE,
  MOVING_REFUSAL,
} from "./loadClaims";
import { ENDED_FILE, EndedRuns, type LineEnded, type LinePeak, lineEndedOf } from "./loadEnded";
import { LoadFront } from "./loadFront";
import {
  callerGone,
  type LoadJobs,
  loadGroupExists,
  programExited,
  stopLoadGroup,
} from "./loadGroup";
import {
  JOURNAL_FILE,
  type LineJournalEntry,
  LoadJournal,
  type LoadJournalEntry,
} from "./loadJournal";
import { compareInLine, type InLine, round, taskHoldings } from "./loadOrder";
import { LoadPlaces } from "./loadPlaces";
import { askOf, moved, raisedReserves, reserveOf } from "./loadReserve";
import { RESTART_PLACES_FILE, RestartPlaces } from "./loadRestartPlaces";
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
  shownTheTasks,
} from "./loadRunCalls";
import { LoadStoreFailure, messageOf, refusalOf, STOP_WORDS } from "./loadStopped";
import { saveHolds } from "./loadStore";
import { awaitsLinux, memoryUsedBytes } from "./memoryUsed";
import { type ProcessReading, readProcesses } from "./processResources";
import { processRoots } from "./processRoots";
import {
  emptyCapacity,
  memoryMarginBytes,
  pressureBlocksAdmission,
  resourceCapacity,
} from "./resourceCapacity";
import type { CpuWindow, ProcessWindow } from "./resourceSampler";
import type { FindServers } from "./runPrograms";
import { RunUse } from "./runUse";
import { NO_SERVICE_ROOM, readServiceRoom, SERVICES_FILE, type ServiceRoom } from "./serviceRoom";
import { windowsJobs } from "./windowsProcesses";

export { PASSING_WINDOW_MS } from "./loadFront";
export {
  JOURNAL_FILE,
  JOURNAL_MAX_BYTES,
  type LineJournalEntry,
  type LoadJournalEntry,
} from "./loadJournal";
export { KEPT_PLACE_MS, MOVED_PLACE_MS } from "./loadPlaces";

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
/** An older app's figures of what each command used, which nothing reads. */
const OLD_RECORDS_FILES = ["records.json", "records.json.new"];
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
  /** Declared runs that may go to GitHub. Absent on a work computer. */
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
  /** What each run's programs use, as the newest process tables measured it. */
  private readonly use: RunUse;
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
  readonly journalLog: LoadJournal;
  private readonly journaledExits = new Set<string>();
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
   * Holds restored from the last app lifetime that nothing since showed alive: no verified
   * claim, nor, for a running one, a process table listing its program. One whose group is
   * gone ended while the app was away, so it leaves with a saved place (`keepRestartPlaces`).
   */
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
   * Waiting holds now running on GitHub or on another of the person's
   * computers (`handOver`), by when that machine started them. Like `uncollected`, admission and the front skip them.
   * In memory only: a restart ends their wrappers.
   */
  private readonly onGithub = new Map<string, { since: number; done?: true; computer?: string }>();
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
   * Window time used by waiting runs that were first in line and are no longer,
   * because a more urgent run joined ahead of them or their priority fell.
   * Infinity is a window already over, as a restart leaves one.
   */
  private readonly used = new Map<string, number>();
  /** What the line had to give when it last compared the run first in line and it did not fit. */
  private room: { id: string; free: LoadDemand; reserve?: LoadDemand } | undefined;
  /**
   * Why the line refuses every claim, and since when on the wall clock. A
   * failed save clears at the first pass whose save lands; an unreadable
   * saved file at startup never clears while the app runs.
   */
  private failure: (LoadStopped & { read: boolean }) | undefined;
  private stopped = false;
  /**
   * The sampler's newest process table and when its reading began, so a
   * claim verifies a caller it already lists without another listing.
   */
  private table: { rows: ProcessReading[]; at: number } | undefined;
  /** The named services as read beside the newest reading, whose memory figure theirs comes off. */
  private services: ServiceRoom = NO_SERVICE_ROOM;
  /** Held claims, each told when the line changes so it can see whether its run did. */
  private readonly listeners = new Set<LoadListener>();
  /** Runs that left the line, oldest first, until the home keeps them (`loadEnded.ts`). */
  private readonly unkept: EndedRuns;
  private readonly front: LoadFront;
  private readonly places: LoadPlaces;
  /** Whether this computer's line kept a holds file before this open (the scheduler's update rule). */
  readonly servedBefore: boolean = true;
  private readonly runCalls: LoadRunCalls;
  private readonly claims: LoadClaims;

  constructor(
    private readonly options: {
      stateFile: string;
      processes?: () => Promise<ProcessReading[] | null>;
      groupExists?: (group: number) => boolean;
      /** What tells whose a process group is; absent, as in a test that starts its runs itself, only group 1 is refused. */
      owners?: GroupOwners;
      /**
       * Windows starts no group for the wrapper, so the line makes its asking
       * program lead a job (`WindowsJobs.lead`), answering its birth, and finds
       * a saved run's job again after a restart (`adopt`). Absent on other systems.
       */
      jobs?: LoadJobs;
      /**
       * The room held for named services outside every task, read before each
       * sample; absent reads this computer's (`readServiceRoom`).
       */
      services?: () => Promise<ServiceRoom>;
      /** Finds the programs that serve a run's own from outside its tree (`usedServers`). */
      servers?: FindServers;
      overridden?: (taskId: string) => boolean;
      /**
       * Whether this computer's System resource scheduler is on, read on every
       * pass (docs/heavy-runs.md, "When the scheduler is off"). Off, every
       * waiting run is admitted at once with nothing compared; absent reads on.
       */
      scheduler?: () => boolean;
      /**
       * The task's priority, 0 urgent to 3 low, read on every pass: waiting runs
       * start by it, then by the memory their task holds, then by join time.
       * Unknown, or anything but 0 to 3, is normal (2).
       */
      priority?: (taskId: string) => number | undefined;
      /**
       * The tasks whose move off this computer waits for a safe pause: their
       * waiting runs leave the line, each keeping its place with the home until
       * the move ends, and their claims are refused, so the command holding the
       * move ends. A running run stays in the line. The whole list, since the
       * home finds it with one read however many tasks wait: a line whose place
       * moves has every held claim ask again in one turn, and asking for each
       * waiting task on each of them held the main thread for up to 618 ms
       * with a hundred claims held (INF-17248).
       */
      moving?: () => ReadonlySet<string>;
      /**
       * The tasks that closed or are closing: their waiting runs leave the line
       * and keep no place, and their claims are refused. A running run stays.
       * Read once a pass, as `moving` is, and asked only whether it holds a
       * task, since every task that ever closed is in it. A work computer's
       * order names none.
       */
      closing?: () => Pick<ReadonlySet<string>, "has">;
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
      /** The programs a Mac's app stopped for opening a device (`CaptureWatch.reading`), which its answers carry. */
      captureStops?: () => LoadSnapshot["captureStops"];
    },
  ) {
    const folder = dirname(options.stateFile);
    this.journalLog = new LoadJournal(options.journalFile ?? join(folder, JOURNAL_FILE));
    try {
      this.held = z.array(heldSchema).parse(JSON.parse(readFileSync(options.stateFile, "utf8")));
    } catch (error) {
      this.held = [];
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.servedBefore = false;
      else this.fail(new LoadStoreFailure("unreadable", { cause: error }), true);
    }
    this.unkept = new EndedRuns(options.endedFile ?? join(dirname(options.stateFile), ENDED_FILE));
    // A file that cannot be removed only takes space: the line reads none of it.
    for (const file of OLD_RECORDS_FILES)
      void rm(join(dirname(options.stateFile), file), { force: true }).catch(() => {});
    this.use = new RunUse(options.servers, options.owners);
    const saved = join(dirname(options.stateFile), RESTART_PLACES_FILE);
    this.places = new LoadPlaces({
      away: new RestartPlaces(saved, this.wallNow(), options.closed),
      now: () => this.now(),
      wallNow: () => this.wallNow(),
      granted: this.granted,
      unclaimed: this.unclaimed,
      restoredRunning: this.restoredRunning,
      used: this.used,
      windowUsed: (held) => this.front.windowUsed(held),
    });
    this.front = new LoadFront({
      now: () => this.now(),
      held: () => this.held,
      used: this.used,
      priorityOf: (taskId) => this.priorityOf(taskId),
      priorities: () => this.priorities(),
      ordered: (priorities) => this.ordered(priorities),
    });
    this.runCalls = new LoadRunCalls({
      check: () => this.check(),
      now: () => this.now(),
      held: () => this.held,
      commit: (next, why, keep, ending) => this.commit(next, why, keep, ending),
      processes: () => (options.processes ?? readProcesses)(),
      rowsFor: (pid) => this.tableWith(pid),
      groupLives: (held) => this.groupLives(held),
      owners: options.owners,
      stopGroup: () => options.stopGroup ?? stopLoadGroup(this.jobs()),
      cancelling: this.cancelling,
      left: this.left,
      peaks: this.use.peaks,
      verified: this.verified,
      leftRuns: () => this.leftRuns,
    });
    this.claims = new LoadClaims({
      options,
      check: () => this.check(),
      now: () => this.now(),
      wallNow: () => this.wallNow(),
      held: () => this.held,
      commit: (next, why, keep, ending, moving) => this.commit(next, why, keep, ending, moving),
      journal: (entry) => this.journal(entry),
      admit: () => this.admit(),
      watch: () => this.watch(),
      snapshot: () => this.snapshot(),
      runOf: (id) => this.runOf(id),
      rowsFor: (pid) => this.tableWith(pid),
      most: () => this.most(),
      empty: () => this.empty(),
      scheduled: () => this.scheduled(),
      jobs: () => this.jobs(),
      keptPlace: (taskId, demand) => this.keptPlace(taskId, demand),
      priorityOf: (taskId) => this.priorityOf(taskId),
      aheadOf: (run) => this.aheadOf(run),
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
    // Before the first `track`, which would count every program of this user as that hold's task's.
    const possible = this.held.filter((held) => !neverATasks(held.pid));
    try {
      this.commit(possible, NEVER_A_TASKS_WHY, false, null);
    } catch {
      // Out where the save fails too, as on a full disk; a later save or open takes it off the disk.
      this.held = possible;
    }
    for (const held of this.held) {
      this.track(held);
      if (held.launch) this.verified.set(held.id, this.now());
      this.unclaimed.add(held.id);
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
    this.front.restore();
    this.watch();
  }

  /** The priorities this line reads are now its home's (`LoadFront.prioritiesArrived`). */
  prioritiesArrived(): void {
    this.front.prioritiesArrived();
  }

  get active(): boolean {
    return this.held.length > 0;
  }

  /** Whether the line holds a run or a place an app restart ended (a work computer's update rule). */
  holdsRun(): boolean {
    return this.held.length > 0 || this.places.anyAway();
  }

  forTask(taskId: string): TaskLoad {
    return {
      claim: (input, hold) => this.claims.claim(taskId, input, hold),
      receipt: (input, permitted) => this.runCalls.receipt(taskId, input, permitted),
      read: () => ({
        runs: this.snapshot().runs.filter((run) => run.taskId === taskId),
        ...(this.scheduled() ? {} : { scheduler: "off" as const }),
      }),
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

  takeContainerRuns(): string[] {
    return this.use.takeContainerRuns();
  }

  /**
   * Another machine started a waiting run first, GitHub's or `computer`, one
   * of the person's own, so it leaves the order while keeping its place.
   * False when the line already started it, or it left.
   */
  handOver(id: string, computer?: string): boolean {
    if (!this.held.some((held) => held.id === id && held.state === "waiting")) return false;
    this.onGithub.set(id, { since: this.wallNow(), ...(computer ? { computer } : {}) });
    this.changedByGithub();
    return true;
  }

  /** The peak of a run that left within `ENDED_KEPT_MS`. */
  leftPeak(id: string): { peakBytes?: number; readings: number } | undefined {
    return this.leftRuns.find((run) => run.id === id);
  }

  /** The result of a handed-over run is ready for its wrapper's claim. */
  githubDone(id: string): void {
    const github = this.onGithub.get(id);
    if (!github) return;
    github.done = true;
    this.changedByGithub();
  }

  /** The other machine could not finish the run, so it takes its old place in the order again. */
  takeBack(id: string): void {
    if (this.onGithub.delete(id)) this.changedByGithub();
  }

  private changedByGithub(): void {
    this.reconsider();
    // A held claim answers on this: its run's order may be the same without it.
    this.notify();
    this.options.changed?.();
  }

  /**
   * The sampler's reading, taken with the named services as they stand now: they
   * are read first, so no run is admitted on the reading without them.
   */
  async sample(...reading: Parameters<LoadLine["observe"]>): Promise<void> {
    this.services = await (this.options.services
      ? this.options.services()
      : readServiceRoom(join(dirname(this.options.stateFile), SERVICES_FILE)));
    this.observe(...reading);
  }

  /** Reuses the sampler's completed reading and metadata; never starts another CPU window. */
  observe(
    observation: ResourceObservation,
    processes: ProcessReading[] | null,
    started = this.now(),
    _window?: ProcessWindow,
    cpuWindow?: CpuWindow,
  ): void {
    if (this.stopped || !this.recover()) return;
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
        const app = appGroupsOf(processes, this.options.owners);
        const possible = this.held.filter((held) => !neverATasks(held.pid, app));
        this.commit(possible, NEVER_A_TASKS_WHY, false, null);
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
        for (const key of this.left.keys())
          if (!byPid.has(Number(key.slice(0, key.indexOf(":"))))) this.left.delete(key);
        this.exited = new Map(
          this.held
            .filter((held) => !predates(held) && programExited(held, byPid))
            .map((held) => [held.id, living.get(held.pid) ?? 0]),
        );
        this.markProgramEnds();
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
      const measured = observation.status === "sampled" ? processes : null;
      this.use.read(measured, this.held, this.latest.at, {
        exited: this.exited,
        uncollected: this.uncollected,
      });
      if (measured) this.raiseReserves();
      for (const held of this.held) {
        if (!this.exited.has(held.id) || this.journaledExits.has(held.id)) continue;
        this.journaledExits.add(held.id);
        this.journal({
          event: "exited",
          taskId: held.taskId,
          hold: held.id,
          demand: held.demand,
          residentBytes: this.use.memory.get(held.id) ?? 0,
          ...this.peakOf(held),
          why: "its program exited; the reservation drops to what its processes use",
        });
      }
      this.admit();
    } catch (error) {
      // A failed declaration store must not turn the independent Use reading unknown.
      this.fail(error);
    }
    // A reading can change a waiting run's reason without changing the saved line.
    this.notify();
  }

  /** Saves what each run past its reservation reserves from now on (`raisedReserves`). */
  private raiseReserves(): void {
    const raised = raisedReserves(this.held, { memory: this.use.memory, exited: this.exited });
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
          residentBytes: this.use.memory.get(held.id) ?? 0,
        });
  }

  /**
   * A restored run this table shows running survived the restart, so its end is its own from
   * here on. A program seen to end while the app runs is saved as over, so a later restart
   * that ends only what it left behind keeps no place for it.
   */
  private markProgramEnds(): void {
    for (const id of this.restoredRunning) if (!this.exited.has(id)) this.unclaimed.delete(id);
    const over = (held: Held) => this.exited.has(held.id) && !this.unclaimed.has(held.id);
    this.commit(this.held.map((held) => (over(held) ? { ...held, over: true as const } : held)));
  }

  /** The home may refresh recorded overrides without collecting another resource sample. */
  reconsider(): void {
    if (this.stopped || !this.recover()) return;
    try {
      this.admit();
    } catch (error) {
      this.fail(error);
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
    return this.lineRuns();
  }

  /**
   * The snapshot a computer answers its home with, which a stopped line still
   * gives, saying why (`load-line-stopped.md`); only a closed line throws.
   */
  reading(): LoadSnapshot {
    if (this.stopped) this.check();
    const stopped = this.stoppedBy();
    return stopped ? { ...this.lineRuns(), stopped } : this.lineRuns();
  }

  private lineRuns(): LoadSnapshot {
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
        const quiet = this.use.quiet.get(held.id);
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
              ...(github.computer ? { computer: github.computer } : {}),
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
            ahead: this.aheadOf(held, priorities, holdings),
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
      ...(this.scheduled() ? {} : { scheduler: "off" as const }),
    };
  }

  private crewReading(): Pick<LoadSnapshot, "crew" | "captureStops"> {
    const crew = this.options.crew?.();
    const captureStops = this.options.captureStops?.();
    return { ...(crew ? { crew } : {}), ...(captureStops?.length ? { captureStops } : {}) };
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

  /**
   * Every held claim told in one round reads one snapshot, made at the first read:
   * telling a claim changes nothing in the line, and each making its own read
   * re-read every task's priority once per claim, tens of milliseconds a pass
   * with a hundred claims held (INF-16412).
   */
  private notify(): void {
    if (this.listeners.size === 0) return;
    let read: { snapshot: LoadSnapshot } | { error: unknown } | undefined;
    const shared = (): LoadSnapshot => {
      if (!read)
        try {
          read = { snapshot: this.snapshot() };
        } catch (error) {
          read = { error };
        }
      if ("error" in read) throw read.error;
      return read.snapshot;
    };
    for (const listener of [...this.listeners]) listener(shared);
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
    const { listed, next } = this.places.given(places, this.held);
    if (next !== this.held) {
      try {
        this.commit(next);
        this.admit();
      } catch (error) {
        this.fail(error);
      }
      this.notify();
    }
    return listed;
  }

  /** The task began `stay` on this computer (`LoadPlaces.beganStay`). */
  beganStay(taskId: string, stay: number): void {
    this.places.beganStay(taskId, stay);
  }

  private keptPlace(
    taskId: string,
    demand: LoadDemand,
  ): { joined?: number; since?: number } | undefined {
    return this.places.take(taskId, demand);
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
   * Memory counted as used less the measured resident memory of every run's programs and
   * what the named services use, whose growth is their jobs' own and no run's, from
   * a fresh reading with a process table. Without the table a run's own memory cannot
   * be told from memory outside it, so there is no figure. A daemon whose run has left the
   * line stays out too: handing it back as growth would credit it to the runs still going.
   */
  private outsideUsed(): number | undefined {
    const current = this.observation();
    // A baseline taken before Linux's figures arrive would keep the WSL machine's cache as used.
    if (!current || !this.use.measured || awaitsLinux(current.value.memory)) return undefined;
    const used = memoryUsedBytes(current.value.memory);
    if (used === undefined) return undefined;
    return used - this.use.resident() - this.services.usedBytes;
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

  /** Whether this computer's System resource scheduler is on (`scheduler`). */
  private scheduled(): boolean {
    return this.options.scheduler?.() !== false;
  }

  private admit(): void {
    this.check();
    this.lapseUncollected();
    const overridden = oncePerTask((taskId) => this.options.overridden?.(taskId) === true);
    // Off, the line compares nothing: no capacity, pressure, disk or too-big check.
    const off = !this.scheduled();
    const most = off ? undefined : this.most();
    if (most !== undefined) {
      // Saved before refusals existed, or claimed without a fresh reading: it can never start.
      const never = this.held.filter(
        (held) =>
          held.state === "waiting" && held.demand.memoryBytes > most && !overridden(held.taskId),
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
    this.claims.leaveForStays();
    // Read once for the whole pass: its commits only take runs out or start them.
    const priorities = this.priorities();
    this.front.mark(priorities);
    const remaining = off ? null : this.capacity();
    const outside = this.outsideUsed();
    // What a running service job may still take, which no reading shows yet.
    const serviceBytes = off ? 0 : this.services.heldBytes;
    let running = 0;
    // What the running runs hold together, each the larger of its reservation and its use.
    let reserved = 0;
    // The most any one running run is reserved below its request. A run that passes its
    // reservation takes its whole request back at once, so a start always leaves that much
    // room; past one, the margin and the crew's ceiling carry the rest.
    let lowered = 0;
    // What the running runs' reservations leave of the crew's ceiling.
    let underCeiling = Infinity;
    if (remaining) {
      // Services run outside the crew's groups, so this comes off the computer's free
      // memory and not off the crew's ceiling.
      remaining.memoryBytes -= serviceBytes;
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
        const resident = this.use.memory.get(held.id) ?? 0;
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
      if (ceiling !== undefined) underCeiling = ceiling - reserved;
    }
    // With nothing running, the front run's memory ask is judged against installed
    // memory less the same margin, not today's free reading (INF-2165 direction A).
    // Pressure and a fresh reading still gate it through capacity().
    // A service's job comes off installed memory too, never off `most`: a run waits
    // out a job, and is not refused for it.
    const lone = this.empty()?.memoryBytes;
    const installed = Math.min(
      (lone ?? 0) - serviceBytes,
      this.options.crewCeiling?.() ?? Number.POSITIVE_INFINITY,
    );
    let front: string | undefined;
    let frontPassing = false;
    let blocked: string | undefined;
    let room: typeof this.room;
    const entries: Omit<LoadJournalEntry, "at">[] = [];
    const pressure = this.observation()?.value.memory.memoryPressure;
    // Counted on as this pass starts runs: only a task holding no more than the front's passes it.
    const holdings = this.holdings();
    const order = this.ordered(priorities, holdings);
    let frontPriority = NORMAL_PRIORITY;
    let frontTask = "";
    const total = this.observation()?.value.memory.totalBytes;
    const margin = total === undefined ? 0 : memoryMarginBytes(total);
    // The room a start has while `kept` stays free for one run to take its request back.
    // The free memory already lacks the margin, which is there for that too, so only the
    // part above it comes off; the crew's ceiling has no such margin under it.
    const roomBeside = (free: number, kept: number): number =>
      Math.min(free - Math.max(0, kept - margin), underCeiling - kept);
    const compared = (kept: number): LoadDemand | null =>
      remaining === null
        ? null
        : running === 0 && serviceBytes === 0
          ? { cpu: round(remaining.cpu), memoryBytes: installed }
          : {
              cpu: round(remaining.cpu),
              memoryBytes: Math.floor(roomBeside(remaining.memoryBytes, kept)),
            };
    const started = new Map<string, Pick<Held, "admitted" | "reserve">>();
    const diskHeld = new Map<string, number>();
    if (off)
      running = this.held.filter(
        (held) => held.state === "running" && !this.exited.has(held.id),
      ).length;
    const disk = off ? undefined : this.disk.pass(this.now(), this.held);
    // Most urgent first, then least held, then in the order they joined; a running run is never in this order.
    for (const held of order) {
      const priority = priorities.get(held.taskId) ?? NORMAL_PRIORITY;
      // No disk pass ran because the scheduler is off: each waiting run starts in this order.
      if (!disk) {
        entries.push({
          event: "admit",
          taskId: held.taskId,
          hold: held.id,
          demand: held.demand,
          ...(priority === NORMAL_PRIORITY ? {} : { priority }),
          running,
          basis: "scheduler-off",
        });
        running++;
        started.set(held.id, { admitted: this.wallNow() });
        continue;
      }
      const overrides = overridden(held.taskId);
      // A disk-held run keeps its place, holds back no other run and starts in this order once its disk is free.
      const diskFreeBytes = overrides ? undefined : disk.held(held.taskId);
      if (diskFreeBytes !== undefined) {
        diskHeld.set(held.id, diskFreeBytes);
        if (!this.diskHeld.has(held.id))
          entries.push({ event: "blocked", taskId: held.taskId, hold: held.id, diskFreeBytes });
        continue;
      }
      const ask = askOf(held.demand);
      const kept = Math.max(lowered, held.demand.memoryBytes - ask.memoryBytes);
      const free = remaining !== null && ask.memoryBytes <= roomBeside(remaining.memoryBytes, kept);
      const measured = remaining !== null && running > 0 && ask.cpu <= remaining.cpu && free;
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
            ? // While a service's job runs, installed memory is not the run's alone:
              // it needs the memory free as well, whatever the processors are doing.
              held.demand.memoryBytes <= installed && (serviceBytes === 0 || free)
            : measured);
      const entry = {
        taskId: held.taskId,
        hold: held.id,
        demand: held.demand,
        ...moved(held.demand, ask),
        ...(priority === NORMAL_PRIORITY ? {} : { priority }),
        capacity: compared(kept),
        ...(serviceBytes ? { serviceBytes } : {}),
        ...(pressure ? { pressure } : {}),
        running,
      };
      if (!overrides && !fits) {
        if (front === undefined) {
          front = held.id;
          frontPriority = priority;
          frontTask = held.taskId;
          // A run that becomes first in this pass, because the first started, has the
          // window time it used before a more urgent run put it back, or none.
          frontPassing = this.front.passing(held.id);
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
        basis: !fits ? "override" : running === 0 && serviceBytes === 0 ? "installed" : "capacity",
        ...(fits && front !== undefined ? { passed: front } : {}),
      });
      if (remaining) {
        remaining.cpu -= ask.cpu;
        remaining.memoryBytes -= ask.memoryBytes;
        underCeiling -= ask.memoryBytes;
      }
      lowered = kept;
      holdings.set(held.taskId, (holdings.get(held.taskId) ?? 0) + held.demand.memoryBytes);
      running++;
      disk.start(held.taskId);
      started.set(held.id, { admitted: this.wallNow(), reserve: ask });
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
    this.front.mark(priorities);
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
        const { admitted: _admitted, reserve: _reserve, ...waiting } = held;
        return { ...waiting, state: "waiting" };
      }),
    );
    for (const held of lapsed) {
      this.admittedAt.delete(held.id);
      this.uncollected.add(held.id);
      this.use.forget(held.id);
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

  /** What each task's running runs hold (`taskHoldings`). */
  private holdings(): Map<string, number> {
    return taskHoldings(this.held, this.exited, this.use.peaks);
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

  /** How many waiting runs in line start ahead of `run` in `ordered`'s order. */
  private aheadOf(run: Held, priorities = this.priorities(), holdings = this.holdings()): number {
    const index = new Map(this.held.map((held, at) => [held, at]));
    const ranked = (held: Held): InLine => ({
      priority: priorities.get(held.taskId) ?? this.priorityOf(held.taskId),
      holding: holdings.get(held.taskId) ?? 0,
      index: index.get(held) ?? -1,
    });
    const own = ranked(run);
    return this.held.filter(
      (other) =>
        other.state === "waiting" &&
        !this.uncollected.has(other.id) &&
        compareInLine(ranked(other), own) < 0,
    ).length;
  }

  /**
   * `keep` holds a leaving waiter's place for `KEPT_PLACE_MS`: only a run whose
   * group or caller ended keeps one, never one that leaves for a move or can never fit.
   * A run restored at boot that ended while the app was away (`unclaimed`) keeps a saved place
   * instead (`keepRestartPlaces`), waiting or running, unless it was already over (`Held.over`).
   * `moving` names waiting runs that leave for their task's move: the home keeps
   * their place until the move ends, so each ended record carries it (`place`).
   * A null `ending` is no run of its task's: only the journal keeps it, never the task's Timeline.
   */
  private commit(
    next: Held[],
    why = "its process group ended",
    keep = true,
    ending?: LoadEnding | null,
    moving?: ReadonlySet<string>,
  ): void {
    if (JSON.stringify(next) === JSON.stringify(this.held)) return;
    const now = this.now();
    this.places.expire(now);
    const restarted = this.held.filter(
      (held) =>
        keep &&
        this.unclaimed.has(held.id) &&
        !held.over &&
        !this.cancelling.has(held.id) &&
        !moving?.has(held.id) &&
        !next.some((row) => row.id === held.id),
    );
    // Saved before the holds, so a quit between the writes loses no place (`RestartPlaces.add`).
    if (restarted.length) next = this.places.keepRestartPlaces(next, restarted);
    // Persist before a caller can receive a grant. A failed write grants nothing.
    saveHolds(this.options.stateFile, next);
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
      if (keep && waiter && !held.over && !this.cancelling.has(held.id)) {
        this.places.keep(held, this.front.since(held.id, now));
      }
      // Whichever pass sees a cancelled run's group end first releases it, and
      // the cancel then finds nothing left to release: the reason stays the cancel.
      const reason = this.cancelling.has(held.id) ? CANCELLED_WHY : why;
      const peak = this.peakOf(held);
      const usedCpu = this.use.cpu(held.id);
      this.use.forget(held.id);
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
      if (ending === null) continue;
      const record = lineEndedOf(held, how, ran, peak, this.wallNow());
      if (moving?.has(held.id)) {
        const used = this.front.windowUsed(held);
        record.place = used === undefined ? {} : { windowUsedMs: Math.round(used) };
      }
      ended.push(record);
    }
    this.unkept.add(ended);
    this.leftRuns = this.leftRuns.filter((run) => run.until > now);
    this.held = next;
    for (const held of next) if (!this.roots.has(held.id)) this.track(held);
    try {
      this.options.changed?.();
    } catch (error) {
      // The holds are saved: a listener's failure, such as the home's task record, is not the line's (#1536).
      console.warn(`[load-line] a listener failed after a save: ${messageOf(error)}`);
    }
    this.notify();
  }

  /** A hold's peak for its journal entries and ended record, marked when a restart cut its count. */
  private peakOf(held: Held): LinePeak {
    const peak = this.runCalls.peakFields(held);
    return held.state === "running" && this.restoredRunning.has(held.id)
      ? { ...peak, countedSinceRestart: true }
      : peak;
  }

  /** The runs that left this line that no home has kept yet (`EndedRuns.read`). */
  endedRuns(): LoadEndedRun[] {
    return this.unkept.read(this.wallNow());
  }

  /** The home kept these ended runs: they leave this line's list for good. */
  endedKept(ids: readonly string[]): void {
    this.unkept.kept(ids);
  }

  private journal(entry: Omit<LoadJournalEntry, "at"> | Omit<LineJournalEntry, "at">): void {
    this.journalLog.add({ at: new Date(this.wallNow()).toISOString(), ...entry });
  }

  private track(held: Held): void {
    this.jobs()?.adopt(held.pid, held.started);
    const shown = shownTheTasks(held, this.options.owners);
    this.roots.set(
      held.id,
      shown ? processRoots.addGroup(held.pid, held.taskId, held.started) : () => {},
    );
  }

  /**
   * Whether a run's group still exists. On a Mac and Linux asking is a signal, so a group not
   * shown to be its task's is not asked: that hold leaves with the first process table that
   * lists no living program in its group (`observe`). On Windows the question reads a job.
   */
  private groupLives(held: Held): boolean {
    if (hostPlatform() !== "win32" && !shownTheTasks(held, this.options.owners)) return true;
    return (this.options.groupExists ?? loadGroupExists)(held.pid);
  }

  private jobs(): LoadJobs | undefined {
    return this.options.jobs ?? (hostPlatform() === "win32" ? windowsJobs : undefined);
  }

  private watch(): void {
    if (this.timer || this.stopped || !this.active) return;
    const pass = () => {
      if (!this.recover()) return;
      try {
        this.commit(this.held.filter((held) => this.groupLives(held)));
        this.admit();
        if (!this.active && this.timer) {
          clearInterval(this.timer);
          this.timer = undefined;
        }
      } catch (error) {
        this.fail(error);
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
    if (this.failure) throw new Error(refusalOf(this.failure.cause));
  }

  /** Why the line refuses every claim and since when, or undefined while it keeps its holds. */
  stoppedBy(): LoadStopped | undefined {
    return this.failure && { cause: this.failure.cause, since: this.failure.since };
  }

  /**
   * A pass's error: a failed save stops the line, journaled and logged once
   * per stop; any other error is logged and the line goes on admitting.
   */
  private fail(error: unknown, read = false): void {
    if (!(error instanceof LoadStoreFailure)) {
      console.warn(`[load-line] a pass failed: ${messageOf(error)}`);
      return;
    }
    if (this.failure) return;
    const why = `${STOP_WORDS[error.stopCause]}: ${messageOf(error.cause)}`;
    this.failure = { cause: error.stopCause, since: this.wallNow(), read };
    console.warn(`[load-line] stopped: ${why}`);
    this.journal({ event: "stopped", why });
  }

  /**
   * While a save failed, saves the holds again: the first save that lands ends
   * the stop, so the store working again starts runs with no restart (#1536).
   * Answers whether the line keeps its holds.
   */
  private recover(): boolean {
    if (!this.failure) return true;
    if (this.failure.read) return false;
    try {
      saveHolds(this.options.stateFile, this.held);
    } catch {
      return false;
    }
    const cause = this.failure.cause;
    this.failure = undefined;
    console.warn("[load-line] resumed: its holds saved again");
    // i18n-exempt: a journal line for reading later, never shown in the window
    this.journal({ event: "resumed", why: `saved again after ${STOP_WORDS[cause]}` });
    return true;
  }

  private now(): number {
    return (this.options.now ?? (() => performance.now()))();
  }

  private wallNow(): number {
    return Math.floor((this.options.wallClock ?? Date.now)());
  }
}

/**
 * A task fact read at most once per task for one pass: the home answers each
 * from its task record, and a line holds several runs of most tasks.
 */
function oncePerTask<T>(read: (taskId: string) => T): (taskId: string) => T {
  const known = new Map<string, T>();
  return (taskId) => {
    if (known.has(taskId)) return known.get(taskId) as T;
    const value = read(taskId);
    known.set(taskId, value);
    return value;
  };
}

/**
 * The line of a computer that runs work, which keeps the overrides, moving
 * tasks and task priorities its home sent in the last `inf:computer:load` order and answers that
 * order with its line facts (src/core/helper/run.ts).
 */
export function workLoadLine(
  options: Omit<
    ConstructorParameters<typeof LoadLine>[0],
    "overridden" | "moving" | "priority" | "scheduler"
  >,
): {
  line: LoadLine;
  answer: (args: unknown) => LoadSnapshot & { ended?: LoadEndedRun[]; placed?: string[] };
} {
  let overrides = new Set<string>();
  let moving = new Set<string>();
  let priorities = new Map<string, number>();
  // On until the home's order says otherwise: an older home, which sends no
  // switch, keeps the line every computer had before the switch.
  let scheduler = true;
  const line = new LoadLine({
    ...options,
    scheduler: () => scheduler,
    overridden: (taskId) => overrides.has(taskId),
    moving: () => moving,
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
      scheduler = request.scheduler !== false;
      line.prioritiesArrived();
      // A home that keeps ended runs always sends endedKept, even empty; an older
      // home sends none and gets none, so they wait for a home that keeps them
      // instead of riding every two-second answer to it.
      if (request.endedKept) line.endedKept(request.endedKept);
      // After the moving list: a place comes only once its task's move ended.
      const placed = request.places ? line.takePlaces(request.places) : undefined;
      line.reconsider();
      return {
        ...line.reading(),
        ...(line.holdsRun() ? { holds: true as const } : {}),
        ...(request.endedKept ? { ended: line.endedRuns() } : {}),
        ...(placed ? { placed } : {}),
      };
    },
  };
}
