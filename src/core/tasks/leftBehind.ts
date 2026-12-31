import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  type KeptLeftovers,
  keptLeftoversSchema,
  type LeftBehind,
  type ProgramOutcome,
  type StopOutcome,
  type TaskStop,
} from "@shared/leftoverPrograms";
import type { LoadRun } from "@shared/load";
import { endHolder } from "../placed/folderHolders";
import { type ProcessReading, readProcesses } from "../placed/processResources";

/**
 * What finished tasks left on this computer (docs/leftover-programs.md,
 * "What a close leaves"): the close keeps each stop it could not finish,
 * with its command, and each program that survived, with its birth, in the
 * task's own folder, readable only by the user. The computer lists them
 * with its finished tasks' runs still in its heavy-run line, and a cleanup
 * look reruns a kept stop or ends a kept program through the app, which
 * checks the program's birth first.
 */

export const KEPT_LEFTOVERS_FILE = "leftovers.json";
/**
 * Beside the task folders, one empty marker per task that keeps something,
 * so the list reads only those tasks, never every folder the computer holds.
 */
export const KEPT_INDEX_DIR = ".left-behind";

/**
 * In the work folder of a computer a first mate moved away from, or stepped
 * down on, one folder per task holding what that first mate's own closes
 * could not stop here (docs/leftover-programs.md, "A first mate's move"):
 * a move never carries a task's `leftovers.json`, so the computer that holds
 * the leftovers keeps the list, and a task's folder here stays until a
 * cleanup look has cleared it. Every task here counts as finished on this
 * computer; the home lists only those it records as finished.
 */
export const FIRST_MATE_LEFT_DIR = "first-mate-left";

const EMPTY: KeptLeftovers = { stops: [], programs: [] };
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What the task's close kept; a missing or unreadable file keeps nothing. */
export function readKept(taskFolder: string): KeptLeftovers {
  try {
    const parsed = keptLeftoversSchema.safeParse(
      JSON.parse(readFileSync(join(taskFolder, KEPT_LEFTOVERS_FILE), "utf8")),
    );
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

function holdsAny(kept: KeptLeftovers): boolean {
  return kept.stops.length > 0 || kept.programs.length > 0;
}

/** The file's text for a task's kept leftovers. */
export function keptLeftoversText(kept: KeptLeftovers): string {
  return `${JSON.stringify(kept)}\n`;
}

/**
 * `from`'s kept leftovers after `into`'s: a stop whose id `into` already
 * holds takes the next free one, since a cleanup look names a kept stop by
 * its task and id, and two computers each count a task's stops from 1.
 */
export function mergeKept(into: KeptLeftovers, from: KeptLeftovers): KeptLeftovers {
  const taken = new Set(into.stops.map((stop) => stop.id));
  let next = 1;
  const stops = from.stops.map((stop) => {
    if (!taken.has(stop.id)) {
      taken.add(stop.id);
      return stop;
    }
    while (taken.has(`s${next}`)) next += 1;
    const id = `s${next}`;
    taken.add(id);
    return { ...stop, id };
  });
  return { stops: [...into.stops, ...stops], programs: [...into.programs, ...from.programs] };
}

/** The marker beside a task's folder that lists it (`KEPT_INDEX_DIR`). */
export function keptMarker(taskFolder: string): string {
  return join(dirname(taskFolder), KEPT_INDEX_DIR, basename(taskFolder));
}

/**
 * Moves what the task's folder `from` keeps to `to`, after what `to`
 * keeps already, with `to`'s marker; answers whether it moved anything.
 */
export async function takeKept(from: string, to: string): Promise<boolean> {
  const moving = readKept(from);
  if (holdsAny(moving)) writeKept(to, mergeKept(readKept(to), moving));
  await rm(join(from, KEPT_LEFTOVERS_FILE), { force: true });
  await rm(keptMarker(from), { force: true });
  return holdsAny(moving);
}

function writeKept(taskFolder: string, kept: KeptLeftovers): void {
  const path = join(taskFolder, KEPT_LEFTOVERS_FILE);
  const marker = keptMarker(taskFolder);
  const index = dirname(marker);
  if (!holdsAny(kept)) {
    rmSync(path, { force: true });
    rmSync(marker, { force: true });
    return;
  }
  mkdirSync(taskFolder, { recursive: true, mode: 0o700 });
  mkdirSync(index, { recursive: true, mode: 0o700 });
  writeFileSync(marker, "", { mode: 0o600 });
  const next = `${path}.next`;
  writeFileSync(next, keptLeftoversText(kept), { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}

/**
 * Keeps what a close could not finish, beside what an earlier close of the
 * same task kept: each stop that failed or did not finish, and each program
 * that survived with a known birth.
 */
export function keepLeftovers(
  taskFolder: string,
  stops: readonly { stop: TaskStop; outcome: StopOutcome }[],
  programs: readonly ProgramOutcome[],
): boolean {
  const keptStops = stops.flatMap(({ stop, outcome }) =>
    outcome.outcome === "ran"
      ? []
      : [
          {
            ...stop,
            outcome: outcome.outcome,
            ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
          },
        ],
  );
  const keptPrograms = programs.flatMap((program) =>
    program.outcome === "survived" && program.started
      ? [{ pid: program.pid, name: program.name, started: program.started }]
      : [],
  );
  if (keptStops.length === 0 && keptPrograms.length === 0) return false;
  const before = readKept(taskFolder);
  const taken = new Set(before.stops.map((stop) => stop.id));
  const known = new Set(before.programs.map(({ pid, started }) => `${pid} ${started}`));
  writeKept(taskFolder, {
    stops: [...before.stops, ...keptStops.filter((stop) => !taken.has(stop.id))],
    programs: [
      ...before.programs,
      ...keptPrograms.filter(({ pid, started }) => !known.has(`${pid} ${started}`)),
    ],
  });
  return true;
}

/** A refusal the stops command shows as it is. */
export type LeftBehindRefusal = { text: string; refused: "refused" | "invalid" };

export type LeftBehindOptions = {
  /** The folder holding one folder per task on this computer. */
  tasksDir: string;
  /**
   * On a computer that runs work, its `FIRST_MATE_LEFT_DIR`, listed after
   * `tasksDir`; an act on a task takes the first of the two that holds it.
   */
  firstMateLeftDir?: string;
  /** Whether the task is finished, as this computer knows it. */
  closed: (task: string) => boolean;
  /** Whether the task's close is still running its own cleanup here. */
  sweeping?: (task: string) => boolean;
  /** This computer's heavy-run line now. */
  runs: () => readonly LoadRun[];
  processes?: () => Promise<ProcessReading[] | null>;
  /** Runs one kept stop again (`runStop`). */
  runStop: (stop: TaskStop, cwd: string) => Promise<StopOutcome>;
  graceMs?: number;
};

/** One computer's record of what its finished tasks left, and the two acts on it. */
export class LeftBehindHere {
  private readonly acting = new Set<string>();
  private readonly sweeps = new Set<string>();

  constructor(private readonly options: LeftBehindOptions) {}

  /**
   * Runs a close's own cleanup of the task; until it ends, the task counts
   * as not finished here, so nothing it is about to end is listed or acted on.
   */
  async sweep<T>(task: string, run: () => Promise<T>): Promise<T> {
    this.sweeps.add(task);
    try {
      return await run();
    } finally {
      this.sweeps.delete(task);
    }
  }

  private finished(task: string): boolean {
    return (
      this.options.closed(task) &&
      !this.sweeps.has(task) &&
      !(this.options.sweeping?.(task) ?? false)
    );
  }

  private indexed(tasksDir: string | undefined): string[] {
    if (tasksDir === undefined) return [];
    let names: string[];
    try {
      names = readdirSync(join(tasksDir, KEPT_INDEX_DIR));
    } catch {
      return [];
    }
    return names
      .filter((task) => {
        if (!TASK_ID.test(task)) return false;
        if (existsSync(join(tasksDir, task, KEPT_LEFTOVERS_FILE))) return true;
        // The task's folder went with retention: its marker goes too.
        rmSync(join(tasksDir, KEPT_INDEX_DIR, task), { force: true });
        return false;
      })
      .sort();
  }

  /**
   * The list: kept stops without their commands, kept programs still running
   * with the same birth, and finished tasks' runs in the line. A program is
   * left out when the process table cannot be read, never guessed alive.
   */
  async list(options: { commands?: boolean } = {}): Promise<LeftBehind> {
    const { tasksDir, firstMateLeftDir } = this.options;
    const own = this.indexed(tasksDir);
    const left = this.indexed(firstMateLeftDir);
    const kept = [
      ...own
        .filter((task) => this.finished(task))
        .map((task) => ({ task, kept: readKept(join(tasksDir, task)) })),
      ...left.map((task) => ({ task, kept: readKept(join(firstMateLeftDir ?? "", task)) })),
    ];
    const rows = kept.some((entry) => entry.kept.programs.length > 0)
      ? await (this.options.processes ?? readProcesses)()
      : null;
    const alive = new Map((rows ?? []).filter((row) => !row.exited).map((row) => [row.pid, row]));
    // A program left running, such as an idle build daemon, often ends by
    // itself: a task that keeps nothing else is clear, and the home stops naming it.
    const holding = new Set([
      ...own.filter((task) => !this.finished(task)),
      ...kept
        .filter(
          ({ kept }) =>
            rows === null ||
            kept.stops.length > 0 ||
            kept.programs.some(({ pid, started }) => alive.get(pid)?.started === started),
        )
        .map(({ task }) => task),
    ]);
    return {
      stops: kept.flatMap(({ task, kept }) =>
        kept.stops.map((stop) => ({
          task,
          id: stop.id,
          label: stop.label,
          outcome: stop.outcome,
          ...(stop.exitCode !== undefined ? { exitCode: stop.exitCode } : {}),
          ...(options.commands
            ? { command: stop.command, ...(stop.cwd !== undefined ? { cwd: stop.cwd } : {}) }
            : {}),
        })),
      ),
      programs: kept.flatMap(({ task, kept }) =>
        kept.programs
          .filter((program) => alive.get(program.pid)?.started === program.started)
          .map((program) => ({ task, ...program })),
      ),
      runs: this.options
        .runs()
        .filter((run) => TASK_ID.test(run.taskId) && this.finished(run.taskId))
        .map((run) => ({ task: run.taskId, id: run.id, state: run.state, demand: run.demand })),
      kept: [...new Set([...own, ...left])].filter((task) => holding.has(task)).sort(),
    };
  }

  /**
   * The task's folder that holds what `pick` finds, with that item: its own
   * once its close here has finished, else the one a first mate left here.
   * `missing` refuses when neither holds it.
   */
  private folderOf<T>(
    task: string,
    pick: (kept: KeptLeftovers) => T | undefined,
    missing: string,
  ): { folder: string; item: T } | LeftBehindRefusal {
    if (!TASK_ID.test(task)) return { text: "Name a task by its id.", refused: "invalid" };
    const folders = [
      ...(this.finished(task) ? [join(this.options.tasksDir, task)] : []),
      ...(this.options.firstMateLeftDir !== undefined
        ? [join(this.options.firstMateLeftDir, task)]
        : []),
    ];
    for (const folder of folders) {
      const item = pick(readKept(folder));
      if (item !== undefined) return { folder, item };
    }
    if (!this.finished(task))
      return {
        text: `Task ${task} is not finished here, or its close is still cleaning up: nothing was done.`,
        refused: "refused",
      };
    return { text: missing, refused: "refused" };
  }

  private keptStop(task: string, id: string) {
    return this.folderOf(
      task,
      (kept) => kept.stops.find((candidate) => candidate.id === id),
      `Task ${task} keeps no stop ${id} here.`,
    );
  }

  /** Writes what the task's folder keeps now; a folder a first mate left here goes once it keeps nothing. */
  private async keep(folder: string, kept: KeptLeftovers): Promise<void> {
    writeKept(folder, kept);
    const { firstMateLeftDir } = this.options;
    if (!holdsAny(kept) && firstMateLeftDir !== undefined && dirname(folder) === firstMateLeftDir)
      await rmdir(folder).catch(() => {});
  }

  private async once<T>(key: string, act: () => Promise<T>): Promise<T | LeftBehindRefusal> {
    if (this.acting.has(key)) return { text: "That is already being done.", refused: "refused" };
    this.acting.add(key);
    try {
      return await act();
    } finally {
      this.acting.delete(key);
    }
  }

  /**
   * Runs a kept stop again, once; it leaves the record when it runs cleanly,
   * and keeps its new outcome otherwise.
   */
  async rerun(task: string, id: string): Promise<StopOutcome | LeftBehindRefusal> {
    const found = this.keptStop(task, id);
    if ("refused" in found) return found;
    const { folder, item: stop } = found;
    return this.once(`${task}:${id}`, async () => {
      const { outcome: _was, exitCode: _code, ...registered } = stop;
      const outcome = await this.options.runStop(registered, folder);
      const now = readKept(folder);
      const was = outcome.outcome;
      await this.keep(folder, {
        ...now,
        stops:
          was === "ran"
            ? now.stops.filter((candidate) => candidate.id !== id)
            : now.stops.map((candidate) =>
                candidate.id === id
                  ? {
                      ...registered,
                      outcome: was,
                      ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
                    }
                  : candidate,
              ),
      });
      return outcome;
    });
  }

  /**
   * Drops a kept stop without running it, for one whose target a cleanup
   * look found already gone.
   */
  async drop(task: string, id: string): Promise<{ label: string } | LeftBehindRefusal> {
    const found = this.keptStop(task, id);
    if ("refused" in found) return found;
    const { folder, item: stop } = found;
    return this.once(`${task}:${id}`, async () => {
      const now = readKept(folder);
      await this.keep(folder, {
        ...now,
        stops: now.stops.filter((candidate) => candidate.id !== id),
      });
      return { label: stop.label };
    });
  }

  /**
   * Ends a kept program: an end request, then a kill after the grace
   * period, each only while the program still has its kept birth. One gone
   * or replaced by a new program of the same number leaves the record.
   */
  async end(task: string, pid: number): Promise<ProgramOutcome | LeftBehindRefusal> {
    const found = this.folderOf(
      task,
      (kept) => kept.programs.find((candidate) => candidate.pid === pid),
      `Task ${task} keeps no program ${pid} here.`,
    );
    if ("refused" in found) return found;
    const { folder, item: program } = found;
    return this.once(`${task}:${pid}`, async (): Promise<ProgramOutcome | LeftBehindRefusal> => {
      const rows = await (this.options.processes ?? readProcesses)();
      if (!rows)
        return {
          text: `The process table could not be read, so program ${pid} was not checked and nothing was signalled. Try again later.`,
          refused: "refused",
        };
      const outcome = await endHolder(
        program,
        this.options.graceMs !== undefined ? { graceMs: this.options.graceMs } : {},
      );
      if (outcome.outcome !== "survived") {
        const now = readKept(folder);
        await this.keep(folder, {
          ...now,
          programs: now.programs.filter(
            (candidate) => candidate.pid !== pid || candidate.started !== program.started,
          ),
        });
      }
      return outcome;
    });
  }
}
