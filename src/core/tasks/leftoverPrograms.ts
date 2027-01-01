import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Said } from "@shared/i18n/said";
import {
  keepsAtClose,
  LEFTOVERS_DATA_KEY,
  type LeftoversReport,
  type LeftProgram,
  leftoversKept,
  leftoversLine,
  leftoversLineSaid,
  type ProgramOutcome,
  reportsAnything,
  type StopOutcome,
  type TaskStop,
} from "@shared/leftoverPrograms";
import { crewGroupsSettled, sliceOwners } from "../crewGroups";
import { gitCleanupKey, hostEnv, takeGitCreated } from "../hostEnv";
import { windowsBash } from "../pi/windowsBash";
import { type DiskPauses, diskPausesAt } from "../placed/diskPauses";
import { endHolder, findFolderHolders, type HolderOptions } from "../placed/folderHolders";
import { processRoots } from "../placed/processRoots";
import { hostPlatform } from "../platform";
import { removeUnlocking } from "../removePastRefusals";
import type { TaskRecord } from "../storage/taskRecords";
import { type KeptJob, type KeptJobs, keptJobsAt } from "./keptJobs";
import { keepLeftovers, LeftBehindHere, type LeftBehindOptions } from "./leftBehind";
import { dropStopsLeftWith, readStopsLeftWith } from "./stopsLeftWith";
import { closedGroupPrograms, type GroupSweep, taskGroupPrograms } from "./taskGroupPrograms";
import { handOverStops, stampGitBranches, takeKeeps, takeStops } from "./taskStops";
import { TEMP_DIR_NAME } from "./taskTemp";
import { endWindowsTree } from "./windowsTree";

/**
 * A closed task's leftovers (docs/leftover-programs.md): what its crewmate started
 * that outlives the commands that started it. The close runs each stop the
 * crewmate registered, newest first, then ends the programs that still hold
 * the task's working copy or temporary folder and belong to no live task,
 * before either folder goes, and those of its own group that nothing says are
 * still needed, leaving a virtual machine or container runtime other work may
 * share. A task carried on by a successor hands its stops to that task and
 * stops nothing, but for those that run in the container this close destroys.
 * The same sweep runs on a computer
 * that runs work, inside its close order, and answers its report home.
 */

/** How long one registered stop may run before it is ended and counted as not finished. */
export const STOP_TIME_MS = 60_000;

/** How long a stop's git key outlives the stop's own time, for a push still being answered at the kill. */
const KEY_MARGIN_MS = 10_000;

/** A task's container as its close finds it: `enter` runs a command inside, while it is there to run one. */
export type ClosingEnvironment = { name: string; enter?: string; close: () => Promise<void> };

export type LeftoverSweep = {
  /**
   * The task whose close this is: its stops may delete the branches it
   * created through this computer's git endpoint. Absent, they get no key
   * that pushes.
   */
  taskId?: string;
  /** The task's own folder, which keeps its stops. */
  taskFolder: string;
  /** The folders whose holders are its leftovers: its working copy and temporary folder. */
  folders: readonly string[];
  /**
   * The container its commands ran in, when it had one. The stops registered
   * inside run there and then it goes, with every program in it. The folders'
   * holders are not looked for: a runtime's own virtual machine holds them
   * for every task's container, and ending it would end the others.
   */
  environment?: ClosingEnvironment;
  /** The task that carries its work on, on this same computer: its folder and key. */
  handTo?: { folder: string; key: string };
  /**
   * What the close does with the task's keeps (docs/leftover-programs.md, "A
   * job the captain asked to keep"): keep them running, or run their removes
   * after the stops. Absent, they are removed. With `handTo`, "keep" leaves
   * them running here instead of handing them on, for a task that may run
   * on another computer; anything else hands them on with the stops.
   */
  keeps?: "keep" | "remove";
  holders?: HolderOptions;
  /** The systemd groups whose programs end with the task (`taskGroupPrograms`). */
  group?: Omit<GroupSweep, "keptFolders"> & { keptFolders?: readonly string[] };
  stopTimeMs?: number;
  graceMs?: number;
  endDiskPauses?: () => Promise<ProgramOutcome[]>;
};

/**
 * Runs one stop in its own process group, in the folder it was registered in
 * when that is still there. On Windows it runs in Git Bash, where the crew's
 * commands run and the stop was written (`windowsBash`), and one that runs
 * past its time ends with every program under it (`taskkill /T`).
 */
export function runStop(
  stop: TaskStop,
  fallbackCwd: string,
  timeMs: number,
  enter?: string,
): Promise<StopOutcome> {
  const cwd = stop.cwd && existsSync(stop.cwd) ? stop.cwd : fallbackCwd;
  // The task's own key opens nothing once it closed, and the key every other
  // child carries only fetches: a stop gets a key that deletes only the
  // branches its task created, closed when the stop ends.
  const key =
    stop.git && !enter
      ? gitCleanupKey(stop.git.task, stop.git.branches, timeMs + KEY_MARGIN_MS)
      : undefined;
  const windows = hostPlatform() === "win32";
  const ownGroup = !windows;
  const bash = windows ? windowsBash() : undefined;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: StopOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A push the endpoint refused fails the stop even when its command
      // went on to exit cleanly, as one ending in `|| true` does.
      const refused = key?.done() ?? [];
      resolve(
        outcome.outcome === "ran" && refused.length > 0
          ? { label: stop.label, outcome: "failed" }
          : outcome,
      );
    };
    let child: ReturnType<typeof spawn>;
    try {
      const shell = enter ?? bash;
      child = spawn(shell ?? stop.command, shell ? ["-c", stop.command] : [], {
        shell: !shell,
        cwd: existsSync(cwd) ? cwd : undefined,
        env: hostEnv(key?.env),
        stdio: "ignore",
        detached: ownGroup,
        windowsHide: true,
      });
    } catch {
      key?.done();
      resolve({ label: stop.label, outcome: "failed" });
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (ownGroup && child.pid) process.kill(-child.pid, "SIGKILL");
        else if (windows && child.pid) endWindowsTree(child.pid, () => child.kill("SIGKILL"));
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      finish({ label: stop.label, outcome: "timed-out" });
    }, timeMs);
    child.once("error", () => finish({ label: stop.label, outcome: "failed" }));
    child.once("exit", (code) =>
      finish(
        code === 0
          ? { label: stop.label, outcome: "ran" }
          : { label: stop.label, outcome: "failed", ...(code !== null ? { exitCode: code } : {}) },
      ),
    );
  });
}

/**
 * Runs one kept job's command in its kept folder. A close's remove and Kept
 * running's Check and Remove all run through it, so a command written with
 * a relative path does the same at each. A folder that is gone is made
 * again, readable only by the user, so the command never runs in the folder
 * that holds every other job's; one that cannot be made runs nothing and
 * counts as failed, so a close goes on to its other leftovers.
 */
export function runKeptCommand(
  label: string,
  command: string,
  folder: string,
  timeMs: number,
): Promise<StopOutcome> {
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch {
    return Promise.resolve({ label, outcome: "failed" });
  }
  const stop: TaskStop = { id: "s1", label, command, cwd: folder, at: 0 };
  return runStop(stop, dirname(folder), timeMs);
}

export function leftBehindHere(
  options: Omit<LeftBehindOptions, "runStop"> & { stopTimeMs?: number },
): LeftBehindHere {
  const { stopTimeMs, ...rest } = options;
  return new LeftBehindHere({
    ...rest,
    runStop: (stop, cwd) => runStop(stop, cwd, stopTimeMs ?? STOP_TIME_MS),
  });
}

export async function sweepLeftovers(input: LeftoverSweep): Promise<LeftoversReport> {
  const paused = (await input.endDiskPauses?.()) ?? [];
  const { environment } = input;
  const timeMs = input.stopTimeMs ?? STOP_TIME_MS;
  const inside = await runInside(input.taskFolder, environment, timeMs);
  // One that could not be destroyed stays in its own record, for the next start to destroy.
  if (environment)
    await environment
      .close()
      .catch(() => inside.push({ label: environment.name, outcome: "failed" }));
  // Its record closed before this sweep, so its key already opens nothing;
  // its stops carry the branches it created on, wherever they run next.
  if (input.taskId) stampGitBranches(input.taskFolder, input.taskId, takeGitCreated(input.taskId));
  // A merged or answered close, or one that leaves the job to a close still to
  // come, keeps the job running, its folder kept: taken before the hand-over,
  // which would take it along.
  const kept: NonNullable<LeftoversReport["kept"]> =
    input.keeps === "keep"
      ? takeKeeps(input.taskFolder)
          .map(({ cwd: _cwd, at: _at, ...job }) => job)
          .reverse()
      : [];
  // A task carried on hands its stops, and any keeps left, to the task that goes on, and runs none.
  const handed = input.handTo
    ? handOverStops(input.taskFolder, input.handTo.folder)
    : { stops: 0, keeps: 0 };
  const handedTo =
    input.handTo && handed.stops + handed.keeps > 0
      ? {
          ...(handed.stops > 0 ? { handed: handed.stops } : {}),
          ...(handed.keeps > 0 ? { handedKeeps: handed.keeps } : {}),
          handedTo: input.handTo.key,
        }
      : {};
  const ran: { stop: TaskStop; outcome: StopOutcome }[] = [];
  const removes: { stop: TaskStop; outcome: StopOutcome }[] = [];
  if (!input.handTo) {
    for (const stop of takeStops(input.taskFolder, { inside: false }))
      ran.push({ stop, outcome: await runStop(stop, input.taskFolder, timeMs) });
    // Any other close removes a job, once, after the stops, in its kept folder as
    // Kept running's Remove does, never in the shell's folder the keep was
    // recorded in, usually the working copy. A remove kept unfinished keeps
    // that folder, so a cleanup look's rerun runs it there too.
    for (const keep of takeKeeps(input.taskFolder)) {
      const stop: TaskStop = {
        id: keep.id,
        label: keep.label,
        command: keep.remove,
        cwd: keep.folder,
        at: keep.at,
      };
      const outcome = await runKeptCommand(keep.label, keep.remove, keep.folder, timeMs);
      // A job removed cleanly takes its kept folder; a failed remove keeps both for a later look.
      // A folder the job left read-only is made writable once; one still not gone stays, never stopping the close.
      if (outcome.outcome === "ran") await removeUnlocking(keep.folder);
      removes.push({ stop, outcome });
    }
  }
  const stops = [...inside, ...ran.map((entry) => entry.outcome)];
  const keepsReport = {
    ...(kept.length > 0 ? { kept } : {}),
    ...(removes.length > 0 ? { removed: removes.map((entry) => entry.outcome) } : {}),
  };
  const unfinished = [...ran, ...removes];
  const group = input.group
    ? await taskGroupPrograms({
        ...input.group,
        folders: input.folders,
        keptFolders: [...(input.group.keptFolders ?? []), ...kept.map((job) => job.folder)],
      })
    : undefined;
  // Its folders go either way, so what still holds them ends (the captain's
  // answer on the review of INF-3447's piece 1), save a job to keep and what
  // another open task is connected to.
  const reading = await findFolderHolders(
    environment ? [] : input.folders.filter((folder) => existsSync(folder)),
    input.holders,
  );
  const spared = new Set(
    [...(group?.jobs ?? []), ...(group?.left.filter(({ why }) => why === "task") ?? [])].map(
      ({ pid }) => pid,
    ),
  );
  const holding = reading.status === "checked" ? reading.holders : [];
  const ending = new Map(
    [
      // Ending a machine other work shares would stop that work's containers.
      ...holding.filter(({ pid, shared }) => !shared && !spared.has(pid)),
      // The work goes on in another task, which may use what this one started.
      ...(input.handTo ? [] : (group?.end ?? [])),
    ].map((holder) => [holder.pid, holder]),
  );
  for (const { pid, started } of paused)
    if (ending.get(pid)?.started === started) ending.delete(pid);
  const programs = [
    ...paused,
    ...(await Promise.all(
      [...ending.values()].map((holder) =>
        endHolder(holder, input.graceMs !== undefined ? { graceMs: input.graceMs } : {}),
      ),
    )),
  ];
  const left = [
    ...(group?.left ?? []),
    ...(input.handTo ? (group?.end ?? []) : []).map((program) => ({
      ...program,
      why: "carried-on" as const,
    })),
  ].filter(({ pid }) => !ending.has(pid));
  // What it could not finish stays here, for a later look (docs/leftover-programs.md).
  const keptInFile = keepLeftovers(input.taskFolder, unfinished, [...programs, ...survivors(left)]);
  return {
    stops,
    programs,
    ...(left.length > 0 ? { left } : {}),
    holders: group === null ? "unreadable" : reading.status,
    ...handedTo,
    ...keepsReport,
    ...(keptInFile ? { keptInFile } : {}),
  };
}

/** Programs left on purpose, as the kept file lists them beside a survivor. */
const survivors = (left: readonly LeftProgram[]): ProgramOutcome[] =>
  left.map(({ why: _why, ...program }) => ({ ...program, outcome: "survived" }));

/**
 * Runs the stops registered inside a container, in it, even when another task
 * carries the work on, since what they stop goes with it. One that has no
 * container left to run in counts as failed and runs nowhere: a command
 * written for the inside never runs on the computer. None is kept for a later
 * look, which would run it there.
 */
async function runInside(
  taskFolder: string,
  environment: ClosingEnvironment | undefined,
  timeMs: number,
): Promise<StopOutcome[]> {
  const outcomes: StopOutcome[] = [];
  for (const stop of takeStops(taskFolder, { inside: true }))
    outcomes.push(
      environment?.enter
        ? await runStop(stop, taskFolder, timeMs, environment.enter)
        : { label: stop.label, outcome: "failed" },
    );
  return outcomes;
}

/**
 * A program in a group another live task declared (a heavy run,
 * `LoadLine`) is that task's, never this one's leftover.
 */
export function ownedByOtherTask(
  taskId: string,
  isLive: (owner: string) => boolean,
): HolderOptions["ownedElsewhere"] {
  return (row) => {
    const group = processRoots.readGroups().get(row.group);
    return group !== undefined && group.owner !== taskId && isLive(group.owner);
  };
}

/** The containers of a computer's tasks (`TaskEnvironments`), as a close reads them. */
export type ClosingEnvironments = {
  closing(taskId: string): Promise<ClosingEnvironment | undefined>;
  /** The cloud sandbox an open task has left, until it is deleted. */
  leaving?(taskId: string): Promise<ClosingEnvironment | undefined>;
};

/** What a computer that runs work keeps of its tasks that the sweep reads (`PlacedTasks`). */
export type PlacedTasksPart = {
  folders(task: string): { root: string; work: string; temp: string };
  has(task: string): boolean;
  state(task: string): { closed: boolean };
};

/**
 * The close order's sweep on a computer that runs work (`inf:session:close`;
 * docs/leftover-programs.md, "On a computer that runs work"): the same
 * guards as at the home, with the task's start time the home sent and the
 * tasks still open there as the live ones.
 */
export function placedLeftovers(
  tasks: PlacedTasksPart,
  {
    environments,
    ...timing
  }: {
    stopTimeMs?: number;
    graceMs?: number;
    pauses?: DiskPauses;
    environments?: ClosingEnvironments;
  } = {},
): (
  task: string,
  close: {
    carriedTo?: { task: string; key: string };
    startedAt?: number;
    keeps?: "keep" | "remove";
  },
) => Promise<LeftoversReport> {
  const isOpen = (owner: string) => tasks.has(owner) && !tasks.state(owner).closed;
  return async (task, { carriedTo, startedAt, keeps }) => {
    const folders = tasks.folders(task);
    const environment = await environments?.closing(task);
    return sweepLeftovers({
      taskId: task,
      taskFolder: folders.root,
      ...(environment ? { environment } : {}),
      ...(timing.pauses
        ? { endDiskPauses: () => timing.pauses?.end(task, timing.graceMs) ?? Promise.resolve([]) }
        : {}),
      folders: [folders.work, folders.temp],
      ...(keeps ? { keeps } : {}),
      ...(carriedTo
        ? { handTo: { folder: tasks.folders(carriedTo.task).root, key: carriedTo.key } }
        : {}),
      holders: {
        ...(startedAt !== undefined ? { startedAt } : {}),
        ownedElsewhere: ownedByOtherTask(task, isOpen),
      },
      group: { owners: [task], isOpen },
      ...timing,
    });
  };
}

type TasksPart = {
  get(id: string): TaskRecord | undefined;
  note(
    id: string,
    line: string | Said,
    options: { news: boolean; feed?: boolean; data?: Record<string, unknown> },
  ): unknown;
  graph: {
    carrierOf(id: string): TaskRecord | undefined;
    escalatedTo(id: string): string[];
  };
};

const closed = (record: TaskRecord): boolean =>
  record.status === "done" || record.status === "dropped";

/**
 * What decides a closed task's kept jobs, at the home and on every computer
 * that runs work (docs/leftover-programs.md, "A task carried on by another").
 */
export type KeepsDecision = {
  /** The open task that carries the work on: its own close decides them, and it takes the stops. */
  next?: TaskRecord;
  /** What this close does with them: kept while `next` is open, else as the deciding close says. */
  keeps: "keep" | "remove";
};

/**
 * A task closed for its own reason decides its jobs itself. A superseded one
 * leaves them to the task that goes on - its stronger-model retry, or the
 * task it was carried on by, followed through each that was superseded in
 * turn - and one already closed has decided them by its own reason. With no
 * task that goes on, they are removed.
 */
export function keepsDecision(
  tasks: Pick<TasksPart, "get" | "graph">,
  record: TaskRecord,
): KeepsDecision {
  const seen = new Set<string>();
  let last = record;
  while (closed(last) && last.closedReason === "superseded" && !seen.has(last.id)) {
    seen.add(last.id);
    const retry = tasks.graph.escalatedTo(last.id).at(-1);
    const next = retry ? tasks.get(retry) : tasks.graph.carrierOf(last.id);
    if (!next) break;
    last = next;
  }
  if (closed(last)) return { keeps: keepsAtClose(last.closedReason) };
  return { ...(last.id !== record.id ? { next: last } : {}), keeps: "keep" };
}

/** A task that has not started and has no computer yet; one running at the home has started. */
export function unplaced(record: Pick<TaskRecord, "status" | "deviceId">): boolean {
  return record.status === "open" && !record.deviceId;
}

export type LeftoverProgramsOptions = {
  crewmatesDir: string;
  /** The home's record of the jobs closes kept running; at `<userData>/kept` when absent. */
  keptJobs?: KeptJobs;
  /**
   * Runs a recorded job's remove where it runs, as Kept running's Remove
   * does (`KeptRunning.remove`), saying how it went; for the jobs left
   * running until a close decided them, which a discard removes.
   */
  removeKept?: (job: KeptJob, say: (text: string) => void) => Promise<{ removed: boolean }>;
  pauses?: DiskPauses;
  environments?: ClosingEnvironments;
  tasks: TasksPart;
  stopTimeMs?: number;
  graceMs?: number;
  /** Whose descendants are the app's own, and how long a lone connection gets to close. */
  group?: Pick<GroupSweep, "appPid" | "settleMs">;
  log?: (line: string) => void;
};

export function noteLeftovers(
  tasks: Pick<TasksPart, "note">,
  taskId: string,
  report: LeftoversReport,
  /** The computer that runs work whose close order answered it; absent for this computer's own sweep. */
  from?: { computer: string; order: string },
): void {
  if (!reportsAnything(report)) return;
  const kept = leftoversKept(report);
  tasks.note(taskId, leftoversLineSaid(report) ?? leftoversLine(report), {
    // A stop that ran nowhere is news too: what it stops may still run there.
    news:
      kept.stops.length > 0 ||
      kept.programs.length > 0 ||
      (report.leftWith ?? []).some((home) => home.stops.length > 0),
    data: {
      [LEFTOVERS_DATA_KEY]: report,
      leftoversComputerId: from?.computer ?? null,
      ...(from ? { leftoversOrder: from.order } : {}),
      leftoversUnresolved: kept.stops.length > 0 || kept.programs.length > 0,
      ...(report.keptInFile ? { leftoversKeptInFile: true } : {}),
    },
  });
}

/**
 * The sweep at this computer, one per close. The close begins it as the
 * record closes and waits for it before the working copy goes; the
 * temporary folder's removal waits for it too (`settled`). A task on
 * another computer has its folders swept there (`SessionHost`), but the
 * stops kept in its folder here - registered before it moved, or handed to
 * it before it started there - still run here.
 */
export class LeftoverPrograms {
  private readonly sweeps = new Map<string, Promise<void>>();
  /** The task's last decision on the jobs left running until a close (`decideKept`), which the next waits for. */
  private readonly deciding = new Map<string, Promise<void>>();
  /** The home's record of the jobs closes kept running, which piece 2 lists (`KeptJobs`). */
  readonly keptJobs: KeptJobs;

  constructor(private readonly options: LeftoverProgramsOptions) {
    this.keptJobs = options.keptJobs ?? keptJobsAt(options.crewmatesDir);
  }

  /**
   * Begins the task's sweep once `after` (its crewmate's stop) settles.
   * Begun again for the same task, it answers the sweep already begun.
   */
  begin(taskId: string, after?: Promise<unknown>): Promise<void> {
    const running = this.sweeps.get(taskId);
    if (running) return running;
    const record = this.options.tasks.get(taskId);
    if (!record || !closed(record)) return Promise.resolve();
    const sweep = (async () => {
      await after?.catch(() => undefined);
      await this.sweep(taskId);
    })()
      .catch((caught: unknown) => {
        this.options.log?.(
          `could not stop the leftovers of ${taskId}: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      })
      .finally(() => this.running.delete(taskId));
    this.running.add(taskId);
    this.sweeps.set(taskId, sweep);
    return sweep;
  }

  /**
   * A task still open left this computer: its container goes, once the stops
   * registered inside have run there. Answers what ran, and throws while the
   * container is not gone, for the move to try again.
   */
  async leave(taskId: string): Promise<LeftoversReport | undefined> {
    const environment = await this.options.environments?.closing(taskId);
    if (!environment) return undefined;
    const stops = await runInside(
      join(this.options.crewmatesDir, taskId),
      environment,
      this.options.stopTimeMs ?? STOP_TIME_MS,
    );
    const report: LeftoversReport = { stops, programs: [], holders: "checked" };
    noteLeftovers(this.options.tasks, taskId, report);
    await environment.close();
    return report;
  }

  /**
   * Runs the stops an open task registered in the cloud sandbox it has just
   * left, there. Once: what the task runs in next keeps its own in the same
   * file. The sandbox stays, for the move to delete.
   */
  async stopInLeft(taskId: string): Promise<void> {
    const left = await this.options.environments?.leaving?.(taskId);
    if (!left) return;
    const stops = await runInside(
      join(this.options.crewmatesDir, taskId),
      left,
      this.options.stopTimeMs ?? STOP_TIME_MS,
    );
    noteLeftovers(this.options.tasks, taskId, { stops, programs: [], holders: "checked" });
  }

  settled(taskId: string): Promise<void> {
    return this.sweeps.get(taskId) ?? Promise.resolve();
  }

  /**
   * Every sweep begun so far, settled, with the jobs it kept recorded: a
   * first mate's move waits for them at its stop, so each job is named
   * under the computer it runs on before the record crosses
   * (docs/leftover-programs.md, "A first mate's move").
   */
  async allSettled(): Promise<void> {
    await Promise.all(this.sweeps.values());
  }

  sweeping(taskId: string): boolean {
    return this.running.has(taskId);
  }

  private readonly running = new Set<string>();

  /**
   * What finished tasks left on this Mac, which the notices list and a
   * cleanup look acts on (docs/leftover-programs.md, "What a close leaves").
   * A task counts once its close here has finished its own cleanup.
   */
  leftBehind(runs: LeftBehindOptions["runs"]): LeftBehindHere {
    return leftBehindHere({
      tasksDir: this.options.crewmatesDir,
      closed: (taskId) => {
        const record = this.options.tasks.get(taskId);
        return record !== undefined && closed(record);
      },
      sweeping: (taskId) => this.sweeping(taskId),
      runs,
    });
  }

  private readonly isOpen = (taskId: string): boolean => {
    const record = this.options.tasks.get(taskId);
    return record !== undefined && !closed(record);
  };

  private groupsOf(owners: readonly string[]): GroupSweep {
    const keptFolders = this.keptJobs
      .list()
      .filter((job) => job.computer === null && owners.includes(job.task))
      .map((job) => job.folder);
    return { ...this.options.group, owners, isOpen: this.isOpen, keptFolders };
  }

  /** The closed tasks with a group here, and their records. */
  private async closedOwners(): Promise<TaskRecord[]> {
    const groups = await crewGroupsSettled();
    if (groups.kind !== "on") return [];
    return (await sliceOwners(groups.crewFolder)).flatMap((owner) => {
      const record = this.options.tasks.get(owner);
      return record && closed(record) ? [record] : [];
    });
  }

  /** The superseded tasks whose work this one carried on, and so whose left programs end with it. */
  private async carriedBy(taskId: string): Promise<string[]> {
    const { graph } = this.options.tasks;
    return (await this.closedOwners())
      .filter((record) => record.id !== taskId && record.closedReason === "superseded")
      .filter((record) => {
        const retry = graph.escalatedTo(record.id).at(-1);
        return graph.carrierOf(retry ?? record.id)?.id === taskId;
      })
      .map((record) => record.id);
  }

  /**
   * At start: names each program still running in a closed task's group, on
   * that task's timeline and in its kept file, once. It ends none: such a
   * task closed before its group was swept, or a quit cut its sweep short,
   * and what may lean on the program since is not known.
   */
  async nameLeft(): Promise<void> {
    for (const record of await this.closedOwners()) {
      if (this.sweeps.has(record.id) || keepsDecision(this.options.tasks, record).next) continue;
      const taskFolder = join(this.options.crewmatesDir, record.id);
      const left = await closedGroupPrograms(this.groupsOf([record.id]), taskFolder);
      if (left.length === 0 || this.sweeps.has(record.id)) continue;
      const keptInFile = keepLeftovers(taskFolder, [], survivors(left));
      noteLeftovers(this.options.tasks, record.id, {
        stops: [],
        programs: [],
        left,
        holders: "checked",
        ...(keptInFile ? { keptInFile } : {}),
      });
    }
  }

  private async sweep(taskId: string): Promise<void> {
    const { tasks, crewmatesDir } = this.options;
    const record = tasks.get(taskId);
    if (!record) return;
    const taskFolder = join(crewmatesDir, taskId);
    const { next, keeps } = keepsDecision(tasks, record);
    // A next task on another computer cannot run the stops there: they run here.
    const handTo =
      next && !next.deviceId
        ? { folder: join(crewmatesDir, next.id), key: next.key || next.id }
        : undefined;
    // One that runs here takes the kept jobs too. Any other finds them running
    // here, listed under this computer until its own close decides them.
    const takesKeeps = handTo !== undefined && next !== undefined && !unplaced(next);
    // Only a task here has its folders here; one on another computer has them swept there.
    const folders = record.deviceId
      ? []
      : [
          ...(record.worktreeDir && record.workspaceState === "present"
            ? [record.worktreeDir]
            : []),
          join(taskFolder, TEMP_DIR_NAME),
        ];
    // One on another computer has its container there.
    const environment = record.deviceId
      ? undefined
      : await this.options.environments?.closing(taskId);
    const report = await sweepLeftovers({
      taskId,
      taskFolder,
      ...(environment ? { environment } : {}),
      ...(this.options.pauses
        ? {
            endDiskPauses: () =>
              this.options.pauses?.end(taskId, this.options.graceMs) ?? Promise.resolve([]),
          }
        : {}),
      folders,
      ...(handTo ? { handTo } : {}),
      keeps: takesKeeps ? "remove" : keeps,
      holders: {
        ...(record.startedAt !== null ? { startedAt: record.startedAt } : {}),
        ownedElsewhere: ownedByOtherTask(taskId, this.isOpen),
      },
      group: this.groupsOf([taskId, ...(await this.carriedBy(taskId))]),
      ...(this.options.stopTimeMs !== undefined ? { stopTimeMs: this.options.stopTimeMs } : {}),
      ...(this.options.graceMs !== undefined ? { graceMs: this.options.graceMs } : {}),
    });
    // What the task registered on a home this one took over from runs only
    // there: the line names it, and each keep is that computer's job, which
    // this close decides as it decides one the task left on a computer it
    // moved off (docs/leftover-programs.md, "A takeover").
    const leftWith = await readStopsLeftWith(taskFolder);
    noteLeftovers(
      tasks,
      taskId,
      leftWith.length
        ? {
            ...report,
            leftWith: leftWith.map((home) => ({
              name: home.name,
              stops: home.stops,
              keeps: home.keeps.map((keep) => keep.label),
            })),
          }
        : report,
    );
    // The line already names each kept job, so a record that cannot be written loses no word of it.
    try {
      this.keptJobs.record(report.kept ?? [], {
        computer: null,
        task: taskId,
        key: record.key,
        ...(next ? { untilClose: true as const } : {}),
      });
      for (const home of leftWith)
        if (home.computer)
          this.keptJobs.record(home.keeps, {
            computer: home.computer,
            task: taskId,
            key: record.key,
            untilClose: true,
          });
    } catch (caught) {
      this.options.log?.(
        `could not record the kept jobs of ${taskId}: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
    if (leftWith.length) await dropStopsLeftWith(taskFolder);
    await this.decideKept(taskId);
  }

  /**
   * Decides the jobs a closed task left running for a close to decide
   * (`KeptJobs.untilClose`): on a computer it moved off while still open, or
   * where it ran when another task carried its work on. One decision at a
   * time per task. Its close sweep asks, and so does a close order there
   * answered after the task closed (`PlacedCloses.closeThere`), whose jobs
   * that sweep could not see yet.
   */
  decideKept(taskId: string): Promise<void> {
    const next = (this.deciding.get(taskId) ?? Promise.resolve())
      .then(async () => {
        const record = this.options.tasks.get(taskId);
        if (!record || !closed(record)) return;
        await this.closeKeptRunning(record);
      })
      .catch((caught: unknown) =>
        this.options.log?.(
          // i18n-exempt: a log line, never shown to a person
          `could not decide the jobs ${taskId} left running: ${caught instanceof Error ? caught.message : String(caught)}`,
        ),
      );
    this.deciding.set(taskId, next);
    void next.finally(() => {
      if (this.deciding.get(taskId) === next) this.deciding.delete(taskId);
    });
    return next;
  }

  /**
   * At start: the closed tasks whose jobs a quit left undecided, since
   * nothing resumes a close sweep the quit cut short.
   */
  decideLeftKept(): Promise<void> {
    const tasks = new Set(
      this.keptJobs
        .list()
        .filter((job) => job.untilClose)
        .map((job) => job.task),
    );
    return Promise.all([...tasks].map((task) => this.decideKept(task))).then(() => undefined);
  }

  /**
   * The task's jobs still waiting for a close (`KeptJobs.untilClose`), decided
   * as `keepsDecision` says: an open task that carries the work on gets them,
   * wherever it runs, and its own close decides them; a keeping close leaves
   * them running for good; any other runs each one's remove where it runs,
   * and one that did not finish stays under Kept running with how it went.
   */
  private async closeKeptRunning(record: TaskRecord): Promise<void> {
    const jobs = this.keptJobs.untilClose(record.id);
    if (jobs.length === 0) return;
    const { next, keeps } = keepsDecision(this.options.tasks, record);
    if (next) {
      this.keptJobs.settle(jobs, { task: next.id, key: next.key || next.id });
      return;
    }
    const remove = this.options.removeKept;
    if (remove && keeps === "remove")
      for (const job of jobs) {
        let said: string | undefined;
        // One that throws, such as a job the captain removed meanwhile, keeps
        // neither the rest nor the settle from going.
        const removed = await remove(job, (text) => {
          said = text;
        }).then(
          (done) => done.removed,
          (caught: unknown) => {
            this.options.log?.(
              // i18n-exempt: a log line, never shown to a person
              `could not remove the kept job "${job.label}" of ${record.id}: ${caught instanceof Error ? caught.message : String(caught)}`,
            );
            return false;
          },
        );
        // One that stays listed is news: it may still run on that computer.
        if (said) this.options.tasks.note(record.id, said, { news: !removed });
      }
    this.keptJobs.settle(jobs);
  }
}

/** The app's own leftover programs, logging to its console. */
export function leftoverProgramsAt(
  crewmatesDir: string,
  keptJobs: KeptJobs,
  tasks: LeftoverProgramsOptions["tasks"],
  removeKept: NonNullable<LeftoverProgramsOptions["removeKept"]>,
  environments: ClosingEnvironments,
): LeftoverPrograms {
  return new LeftoverPrograms({
    crewmatesDir,
    keptJobs,
    removeKept,
    environments,
    pauses: diskPausesAt(dirname(crewmatesDir)),
    tasks,
    log: (line) => console.warn(`[leftovers] ${line}`),
  });
}
