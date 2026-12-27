import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { commandOf } from "./commandKey";
import type { LoadClaim } from "./loadClaims";
import { CANCELLED_WHY } from "./loadRunCalls";
import {
  type CensoredRun,
  CHECK_REPORTS,
  type CheckHistory,
  FORECAST_AFTER_RUNS,
  type ForecastRun,
  fromChecks,
  GaussianForecaster,
  mixture,
  type PastRun,
  pastElapsed,
  quantiles,
} from "./runForecast";

/**
 * The forecasts of one computer's line (docs/heavy-runs.md, "How long a run
 * will take"). It learns from the line's journal alone: the lines already there
 * when it opens, then each entry as the line writes it. It changes nothing the
 * line decides.
 */

/** The newest ended runs kept in memory. */
const KEPT_RUNS = 1000;
/** A run the journal shows running this long ago with no end lost its end entry. */
const OPEN_KEPT_MINUTES = 24 * 60;
const CHECK_TIMES_KEPT = 20;
export const STEP_NAMES_KEPT = 20;
/** What a step or check name may be: a name, never a sentence, path, address or assignment. */
export const STEP_NAME = /^:?[A-Za-z0-9_.*-]+(:[A-Za-z0-9_.*-]+)*$/;
export const STEP_NAME_LENGTH = 80;
export const isStepName = (value: unknown): value is string =>
  typeof value === "string" && value.length <= STEP_NAME_LENGTH && STEP_NAME.test(value);

/** The names in the run wrapper's comma-separated list that are step names. */
export function stepNames(list: string): string[] {
  return [...new Set(list.split(",").filter(isStepName))].slice(0, STEP_NAMES_KEPT);
}

const commandKeys = new Map<string, string>();
const COMMAND_KEYS_KEPT = 500;

/**
 * What forecasts keep of a claim: its command's digest tied to its folder of
 * its project, so one command reads as itself from any working copy, its step
 * names and whether it could leave. Never a word of the command beyond a name.
 */
export async function runAbout(
  claim: { command?: string; steps?: string; leave?: string },
  cwd: string,
): Promise<LoadClaim["about"]> {
  const { command, steps, leave } = claim;
  if (command === undefined && steps === undefined) return undefined;
  let key: string | undefined;
  if (command !== undefined) {
    const asked = `${cwd}\0${command}`;
    key = commandKeys.get(asked);
    if (!key) {
      // A wrapper claims every two seconds, so git is asked once for each run.
      key = await commandOf(cwd, command).then(
        (of) => of.key,
        // Outside a repository: hashed here, so whatever a claim sent is never kept as words.
        () => createHash("sha256").update(command).digest("hex"),
      );
      if (commandKeys.size >= COMMAND_KEYS_KEPT) commandKeys.clear();
      commandKeys.set(asked, key);
    }
  }
  const names = stepNames(steps ?? "");
  return {
    ...(key ? { command: key } : {}),
    ...(names.length ? { steps: names } : {}),
    canLeave: leave !== undefined,
  };
}

/** The minutes a range holds: its 10th, 50th and 90th quantiles of 100. */
export type ForecastRange = [number, number, number];
const rangeOf = (of: readonly number[]): ForecastRange =>
  [of[9], of[49], of[89]].map((minutes) => Math.round(minutes! * 1000) / 1000) as ForecastRange;

type Entry = { event?: unknown; hold?: unknown; [key: string]: unknown };
type Run = ForecastRun & {
  hold: string;
  canLeave: boolean;
  admitted?: number;
  exited?: number;
  checks: Map<string, number>;
  /** Its forecast's equally likely minutes, made when it joined. */
  joinedForecast?: Promise<number[] | undefined>;
  range?: ForecastRange;
};
type Ended = PastRun & { checks: ReadonlyMap<string, number> };

export class RunForecasts {
  private readonly open = new Map<string, Run>();
  private readonly done: Ended[] = [];
  private readonly cancelled: CensoredRun[] = [];
  private readonly checkTimes = new Map<string, number[]>();
  /** Holds whose end was seen, so the journal's own copy of a live run is not read twice. */
  private readonly over = new Set<string>();
  /** How many runs ever ended here, which tells the Gaussian process its runs changed. */
  private counted = 0;
  private readonly gaussian = new GaussianForecaster(() => nextTurn());
  private readonly ready: Promise<void>;
  /** One forecast at a time: a fit in progress is shared, never started twice. */
  private queue: Promise<unknown> = Promise.resolve();

  /** `write` adds a journal entry, with the journal's `file` read once for the runs before. */
  constructor(
    file: string,
    private readonly write: (entry: {
      event: "forecast";
      taskId: string;
      hold: string;
      range: ForecastRange;
      canLeave: boolean;
      from: "history" | "checks";
    }) => void,
  ) {
    this.ready = readFile(file, "utf8").then(
      (text) => this.replay(text),
      () => {},
    );
  }

  private replay(text: string): void {
    const live = new Set([...this.open.keys(), ...this.over]);
    for (const line of text.split("\n")) {
      let entry: Entry;
      try {
        entry = JSON.parse(line) as Entry;
      } catch {
        continue;
      }
      if (entry && typeof entry.hold === "string" && !live.has(entry.hold))
        this.apply(String(entry.at), entry);
    }
  }

  /**
   * Reads one entry the line is writing at `at`, and answers what the journal
   * line gains from it: an ended run's real time and its forecast range.
   */
  observe(
    at: string,
    entry: object,
  ): { ranMinutes?: number; range?: ForecastRange; canLeave?: boolean } {
    const seen = entry as Entry;
    const added = this.apply(at, seen);
    if (seen.event === "wait" && typeof seen.hold === "string") this.forecastJoin(seen.hold);
    return added;
  }

  private apply(
    at: string,
    entry: Entry,
  ): { ranMinutes?: number; range?: ForecastRange; canLeave?: boolean } {
    const minute = Date.parse(at) / 60_000;
    const hold = entry.hold;
    if (typeof hold !== "string" || !Number.isFinite(minute)) return {};
    if (entry.event === "wait") {
      const demand = entry.demand as { cpu?: unknown; memoryBytes?: unknown } | undefined;
      if (typeof demand?.cpu !== "number" || typeof demand.memoryBytes !== "number") return {};
      this.open.set(hold, {
        hold,
        task: String(entry.taskId),
        cpu: demand.cpu,
        memoryBytes: demand.memoryBytes,
        ...(typeof entry.command === "string" ? { command: entry.command } : {}),
        steps: Array.isArray(entry.steps) ? entry.steps.filter(isStepName) : [],
        canLeave: entry.canLeave === true,
        joined: minute,
        running: this.running(minute).length,
        checks: new Map(),
      });
      return {};
    }
    const run = this.open.get(hold);
    if (!run) return {};
    if (entry.event === "admit") run.admitted = minute;
    else if (entry.event === "lapse") delete run.admitted;
    else if (entry.event === "exited") run.exited = minute;
    else if (entry.event === "forecast" && Array.isArray(entry.range))
      run.range = entry.range as ForecastRange;
    else if (entry.event === "check" && isStepName(entry.check)) {
      if (typeof entry.seconds === "number" && entry.seconds >= 0) {
        const took = entry.seconds / 60;
        run.checks.set(entry.check, (run.checks.get(entry.check) ?? 0) + took);
      }
    } else if (entry.event === "release") {
      this.open.delete(hold);
      this.over.add(hold);
      // `ran: false` marks a run whose wrapper was never told to start it.
      const ran = run.admitted !== undefined && entry.ran !== false;
      const minutes = ran
        ? Math.max(0, (run.exited ?? minute) - (run.admitted as number))
        : undefined;
      if (minutes !== undefined) this.ended(run, minutes, entry.why === CANCELLED_WHY);
      return {
        ...(minutes === undefined ? {} : { ranMinutes: Math.round(minutes * 1000) / 1000 }),
        ...(run.range ? { range: run.range } : {}),
        canLeave: run.canLeave,
      };
    }
    return {};
  }

  private ended(run: Run, minutes: number, cancelled: boolean): void {
    const { hold: _hold, joinedForecast: _forecast, range: _range, ...facts } = run;
    if (cancelled) {
      this.cancelled.push({ ...facts, minutes });
      if (this.cancelled.length > KEPT_RUNS) this.cancelled.shift();
      return;
    }
    this.counted++;
    this.done.push({ ...facts, minutes });
    if (this.done.length > KEPT_RUNS) this.done.shift();
    for (const [name, took] of run.checks) {
      const times = this.checkTimes.get(name) ?? [];
      this.checkTimes.set(name, [...times, took].slice(-CHECK_TIMES_KEPT));
    }
  }

  private running(minute: number): (Run & { admitted: number })[] {
    return [...this.open.values()].filter(
      (run): run is Run & { admitted: number } =>
        run.admitted !== undefined &&
        run.admitted <= minute &&
        minute - run.admitted < OPEN_KEPT_MINUTES,
    );
  }

  /**
   * The checks a run is expected to make: those its words name, else those the
   * last ended run of its command reported.
   */
  private expectedChecks(run: Run): string[] {
    const named = run.steps.filter(
      (name) => (this.checkTimes.get(name)?.length ?? 0) >= CHECK_REPORTS,
    );
    if (named.length) return named;
    if (run.command === undefined) return [];
    const last = this.done.findLast((past) => past.command === run.command && past.checks.size);
    return last ? [...last.checks.keys()] : [];
  }

  private checkHistory(): CheckHistory {
    const outside = this.done
      .filter((run) => run.checks.size)
      .slice(-CHECK_TIMES_KEPT)
      .map((run) => run.minutes - [...run.checks.values()].reduce((a, b) => a + b, 0));
    return { checks: this.checkTimes, outside };
  }

  private fromHistory(run: Run, minute: number): Promise<number[] | undefined> {
    const next = this.queue.then(async () => {
      await this.ready;
      if (this.done.length < FORECAST_AFTER_RUNS) return undefined;
      const censored = [
        ...this.cancelled,
        ...this.running(minute)
          .filter((other) => other.hold !== run.hold)
          .map((other) => ({ ...other, minutes: minute - other.admitted })),
      ];
      return mixture(this.gaussian, run, this.done, censored, this.counted);
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /** Forecasts a run that just joined and journals its range; a failure costs only the range. */
  private forecastJoin(hold: string): void {
    const run = this.open.get(hold);
    if (!run) return;
    run.joinedForecast = this.fromHistory(run, run.joined);
    void run.joinedForecast
      .then(async (history) => {
        await this.ready;
        const checks = fromChecks(this.expectedChecks(run), new Map(), this.checkHistory());
        const minutes = checks ?? history;
        if (!minutes || this.open.get(hold) !== run) return;
        run.range = rangeOf(quantiles(minutes));
        this.write({
          event: "forecast",
          taskId: run.task,
          hold,
          range: run.range,
          canLeave: run.canLeave,
          from: checks ? "checks" : "history",
        });
      })
      // i18n-exempt: a log line
      .catch((error) => console.warn(`[run-forecast] no forecast: ${(error as Error).message}`));
  }

  /**
   * The 100 quantiles of a run's whole minutes at `now` (a wall clock in
   * milliseconds), for a running run only the times past what it has run; none
   * for a run the line does not hold or with too little history.
   */
  async forecast(hold: string, now: number): Promise<number[] | undefined> {
    await this.ready;
    const run = this.open.get(hold);
    if (!run) return undefined;
    run.joinedForecast ??= this.fromHistory(run, run.joined);
    const history = await run.joinedForecast;
    const minutes =
      fromChecks(this.expectedChecks(run), run.checks, this.checkHistory()) ?? history;
    if (!minutes) return undefined;
    const elapsed = run.admitted === undefined ? 0 : (run.exited ?? now / 60_000) - run.admitted;
    return quantiles(elapsed > 0 ? pastElapsed(minutes, elapsed) : minutes);
  }

  /** Resolves once every forecast asked so far is made: a test waits for it. */
  async settled(): Promise<void> {
    await this.queue;
    // The range is written one turn after the forecast it comes from.
    await nextTurn();
  }
}
