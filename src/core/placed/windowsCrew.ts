import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { dirname } from "node:path";
import type { CrewMemoryEvent, LoadSnapshot } from "@shared/load";
import { z } from "zod";
import { crewCeiling, RESERVE_STEP_BYTES } from "../crewGroups";
import {
  CREW_EVENT_KEEP_MS,
  CREW_EVENTS_MAX,
  CREW_MEMORY_INTERVAL_MS,
  HELD_QUIET_MS,
  RESERVE_REFRESH_MS,
} from "./crewMemory";
import {
  type CrewRefusal,
  crewJobName,
  readWindowsCommits,
  readWindowsProcesses,
  type SavedCrewTask,
  type WindowsJobs,
  windowsJobs,
} from "./windowsProcesses";

/**
 * Holds every task program on a Windows PC under one memory ceiling, and
 * tells a task's crewmate when Windows refused one of its programs memory
 * there (#480, INF-11789's plan, part 3).
 *
 * Windows has no out-of-memory killer: a program that fills the commit limit
 * (installed memory plus the page file) makes every other program's next
 * allocation fail, the app's included, and a renderer that cannot allocate
 * crashes. Each task program the app starts leads a job of its own inside
 * one crew job (`WindowsJobs.openCrew`), which limits the private memory of
 * all of them together to part 2's ceiling: installed memory less a reserve
 * for the app and the desktop (`crewCeiling`). Past it Windows refuses the
 * task program's allocation, and the program fails or handles it as it
 * would at the commit limit; the app keeps the room it reserved. The app
 * stops, pauses and slows nothing itself.
 *
 * Windows reports each refusal on the crew job's port. A task is told once
 * per stretch of refusals, and again only after `HELD_QUIET_MS` without one.
 *
 * A program a command left running outlives the app (docs/heavy-runs.md,
 * "On Windows"), so the crew job is named after the data folder and each
 * program in it holds a handle that keeps the name. An app that restarts
 * reopens it, sets its limit again and reads its refusals on a new port;
 * the task jobs it saved (`SavedTasks`) tell whose leftover program a
 * refusal was.
 */

/** Names this run of the app: its start time, which no later run repeats. */
const RUN = Date.now().toString(36);

type Kept = CrewMemoryEvent & { at: number };

export type WindowsCrewHost = {
  jobs: Pick<
    WindowsJobs,
    | "openCrew"
    | "crewReopened"
    | "adoptCrewTask"
    | "crewSaved"
    | "crewRefusals"
    | "crewTasks"
    | "members"
  >;
  /** The crew job's name, the same for every run of the app on this data folder. */
  name: string;
  saved: { read: () => SavedCrewTask[]; write: (tasks: SavedCrewTask[]) => void };
  totalBytes: () => number;
  /** Each program's private memory, by its number; null when unreadable. */
  commits: () => Map<number, number> | null;
  /** The app's own programs, outside every task program's job. */
  appPids: (taskPids: ReadonlySet<number>) => number[] | null;
  now: () => number;
  run: string;
};

export class WindowsCrew {
  private ceiling: { reserveBytes: number; ceilingBytes: number } | undefined;
  private appMost = 0;
  private lastRefresh = 0;
  private readonly refusedAt = new Map<string, number>();
  /**
   * Each task's programs' private memory together at the last look:
   * a program refused memory usually ends on it, taking its job's
   * programs with it, before the look that reads the refusal.
   */
  private readonly taskMemory = new Map<string, number>();
  private kept: Kept[] = [];
  private sequence = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private savedText = "";
  private adoptedJobs = 0;

  constructor(
    private readonly host: WindowsCrewHost,
    private readonly onEvent?: (event: CrewMemoryEvent) => void,
  ) {}

  /**
   * Makes the crew job at the ceiling for the app's memory now, or reopens
   * the one an earlier run left with the task jobs it saved; false where
   * Windows would not.
   */
  open(): boolean {
    const next = crewCeiling(this.host.totalBytes(), this.appMemory());
    if (!this.host.jobs.openCrew(next.ceilingBytes, this.host.name)) return false;
    if (this.host.jobs.crewReopened())
      for (const task of this.host.saved.read())
        if (this.host.jobs.adoptCrewTask(task)) this.adoptedJobs += 1;
    this.ceiling = next;
    this.lastRefresh = this.host.now();
    this.save();
    return true;
  }

  /** The task jobs adopted after a restart, for the start line. */
  adopted(): number {
    return this.adoptedJobs;
  }

  start(): () => void {
    this.timer ??= setInterval(() => this.look(), CREW_MEMORY_INTERVAL_MS);
    this.timer.unref?.();
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  ceilingBytes(): number | undefined {
    return this.ceiling?.ceilingBytes;
  }

  /** What the load reading carries: the ceiling and the events of the last ten minutes. */
  reading(): { ceilingBytes: number; events: CrewMemoryEvent[] } | undefined {
    if (!this.ceiling) return undefined;
    const now = this.host.now();
    this.kept = this.kept.filter((event) => now - event.at <= CREW_EVENT_KEEP_MS);
    return {
      ceilingBytes: this.ceiling.ceilingBytes,
      events: this.kept
        .slice(-CREW_EVENTS_MAX)
        .map(({ at, ...event }) => ({ ...event, agoMs: Math.max(0, now - at) })),
    };
  }

  /** Reads the refusals Windows reported since the last look, and sizes the reserve again once a minute. */
  look(): void {
    const ceiling = this.ceiling;
    if (!ceiling) return;
    const now = this.host.now();
    const refused = this.host.jobs.crewRefusals();
    if (now - this.lastRefresh >= RESERVE_REFRESH_MS) {
      this.lastRefresh = now;
      this.refresh(ceiling);
    }
    const measured = this.measure();
    const byTask = new Map<string, CrewRefusal>();
    for (const refusal of refused) byTask.set(refusal.task.owner, refusal);
    for (const [owner, { task, peakBytes }] of byTask) {
      const quietSince = this.refusedAt.get(owner);
      this.refusedAt.set(owner, now);
      if (quietSince !== undefined && now - quietSince <= HELD_QUIET_MS) continue;
      const memoryBytes = Math.max(measured.get(owner) ?? 0, this.taskMemory.get(owner) ?? 0);
      this.keep({
        taskId: owner,
        kind: "held",
        refused: true,
        ...(task.label === undefined ? {} : { program: task.label.slice(0, 200) }),
        memoryBytes,
        ...(peakBytes === undefined ? {} : { committedPeakBytes: peakBytes }),
        ceilingBytes: this.ceiling?.ceilingBytes ?? ceiling.ceilingBytes,
      });
    }
    this.taskMemory.clear();
    for (const [owner, bytes] of measured) this.taskMemory.set(owner, bytes);
    this.save();
  }

  /** Writes the task jobs the app keeps when they changed since the last write. */
  private save(): void {
    const tasks = this.host.jobs.crewSaved();
    const text = JSON.stringify(tasks);
    if (text === this.savedText) return;
    try {
      this.host.saved.write(tasks);
      this.savedText = text;
    } catch {
      // Unwritten now, written at the next look.
    }
  }

  /** Each task's programs' private memory together now, for the tasks with a program in the crew. */
  private measure(): Map<string, number> {
    const measured = new Map<string, number>();
    const tasks = this.host.jobs.crewTasks();
    if (tasks.size === 0) return measured;
    const members = this.host.jobs.members();
    const commits = this.host.commits();
    if (!members || !commits) return measured;
    for (const [leader, pids] of members) {
      const owner = tasks.get(leader)?.owner;
      if (owner === undefined) continue;
      let bytes = measured.get(owner) ?? 0;
      for (const pid of pids) bytes += commits.get(pid) ?? 0;
      measured.set(owner, bytes);
    }
    return measured;
  }

  /** The app's most private memory so far, outside every task program's job. */
  private appMemory(): number {
    const tasks = this.host.jobs.crewTasks();
    const taskPids = new Set<number>();
    for (const [leader, pids] of this.host.jobs.members() ?? [])
      if (tasks.has(leader)) for (const pid of pids) taskPids.add(pid);
    const commits = this.host.commits();
    const app = this.host.appPids(taskPids);
    if (commits && app) {
      let bytes = 0;
      for (const pid of app) bytes += commits.get(pid) ?? 0;
      this.appMost = Math.max(this.appMost, bytes);
    }
    return this.appMost;
  }

  /** Lowers the limit when the app has grown past what the reserve allowed for; never raises it. */
  private refresh(ceiling: { reserveBytes: number; ceilingBytes: number }): void {
    const next = crewCeiling(this.host.totalBytes(), this.appMemory());
    if (next.reserveBytes < ceiling.reserveBytes + RESERVE_STEP_BYTES) return;
    if (this.host.jobs.openCrew(next.ceilingBytes)) this.ceiling = next;
  }

  private keep(event: Omit<CrewMemoryEvent, "id" | "agoMs">): void {
    this.sequence += 1;
    const id = `${this.host.run}-${this.sequence}`;
    this.kept.push({ ...event, id, agoMs: 0, at: this.host.now() });
    this.onEvent?.({ ...event, id, agoMs: 0 });
  }
}

/** This process and every program it started, outside a task program's job. */
export function appProcesses(
  // Rows read as `readWindowsProcesses` reads them, where a parent number
  // Windows gave a newer program already reads as no parent.
  rows: readonly { pid: number; parent: number }[],
  root: number,
  taskPids: ReadonlySet<number>,
): number[] {
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.parent);
    if (list) list.push(row.pid);
    else children.set(row.parent, [row.pid]);
  }
  const found: number[] = [];
  const seen = new Set<number>();
  const queue = rows.some((row) => row.pid === root) ? [root] : [];
  while (queue.length > 0) {
    const pid = queue.pop() as number;
    if (seen.has(pid) || taskPids.has(pid)) continue;
    seen.add(pid);
    found.push(pid);
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return found;
}

const savedSchema = z.array(
  z.object({
    pid: z.number().int().positive(),
    started: z.string().min(1),
    owner: z.string().min(1),
    label: z.string().optional(),
  }),
);

/**
 * The task jobs the crew job holds, which the next run of the app adopts.
 * `WindowsCrew` is the file's one writer; a file it cannot read holds none.
 */
export function savedTasks(file: string): WindowsCrewHost["saved"] {
  return {
    read: () => {
      try {
        return savedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      } catch {
        return [];
      }
    },
    write: (tasks) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.new`;
      writeFileSync(temporary, JSON.stringify(tasks), { mode: 0o600 });
      renameSync(temporary, file);
    },
  };
}

function localHost(stateFile: string): WindowsCrewHost {
  return {
    jobs: windowsJobs,
    name: crewJobName(stateFile),
    saved: savedTasks(stateFile),
    totalBytes: totalmem,
    commits: readWindowsCommits,
    appPids: (taskPids) => {
      const rows = readWindowsProcesses();
      return rows ? appProcesses(rows, process.pid, taskPids) : null;
    },
    now: Date.now,
    run: RUN,
  };
}

/**
 * Starts the crew job and its watch, saving its task jobs in `stateFile`;
 * undefined where Windows would not make the crew job.
 */
export function startWindowsCrew(stateFile: string):
  | {
      crew: () => LoadSnapshot["crew"];
      ceiling: () => number | undefined;
      stop: () => void;
    }
  | undefined {
  const crew = new WindowsCrew(localHost(stateFile));
  if (!crew.open()) {
    console.info("[crew-job] off: Windows would not make or limit the crew job");
    return undefined;
  }
  console.info(
    `[crew-job] on: task programs held to ${crew.ceilingBytes()} bytes together${crew.adopted() > 0 ? `, ${crew.adopted()} task jobs found from before a restart` : ""}`,
  );
  const stop = crew.start();
  return { crew: () => crew.reading(), ceiling: () => crew.ceilingBytes(), stop };
}
