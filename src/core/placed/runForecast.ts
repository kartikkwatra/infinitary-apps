/**
 * The arithmetic of a heavy run's forecast (docs/heavy-runs.md, "How long a run
 * will take"): two methods, each a set of quantiles of log minutes from ended
 * runs, averaged as an equal mixture. Nothing here reads a clock or a file.
 */

export const FORECAST_QUANTILES = 100;
/** The Gaussian process learns from this many of the newest ended runs; its cost grows as the cube. */
export const FIT_RUNS = 400;
/** Under this many ended runs there is no forecast. */
export const FORECAST_AFTER_RUNS = 8;
/** A run's time is read as at least this, since its log is taken. */
const SHORTEST_MINUTES = 0.01;
/** Fitting waits for this many runs, then repeats each time they grew by a quarter. */
const FIT_AFTER_RUNS = 30;
const FIT_GROWTH = 1.25;
const FIT_STEPS = 30;
const FIT_RATE = 0.12;
/** Multiply-adds between two pauses, about a few milliseconds of work. */
const PAUSE_WORK = 2_000_000;

export type ForecastRun = {
  task: string;
  memoryBytes: number;
  cpu: number;
  /** A digest naming the command, the same for the same command; absent when unknown. */
  command?: string;
  /** The names of the checks, tests and build steps the run's words hold. */
  steps: readonly string[];
  /** When it joined the line, in minutes on one computer's clock. */
  joined: number;
  /** How many runs were running when it joined. */
  running: number;
};
export type PastRun = ForecastRun & { minutes: number };
/** A run that has run at least this long and has not ended by itself: running, or cancelled. */
export type CensoredRun = ForecastRun & { minutes: number };

export type Pause = () => Promise<unknown>;

const levels = Array.from({ length: FORECAST_QUANTILES }, (_, i) => (i + 0.5) / FORECAST_QUANTILES);
const logMinutes = (minutes: number) => Math.log(Math.max(minutes, SHORTEST_MINUTES));
const size = (run: ForecastRun) => `${run.memoryBytes}/${run.cpu}`;

/** Linear interpolation of `ys` over rising `xs`, held flat past either end. */
function interpolate(at: number, xs: ArrayLike<number>, ys: ArrayLike<number>): number {
  let low = 0;
  let high = xs.length - 1;
  if (at <= (xs[0] as number)) return ys[0] as number;
  if (at >= (xs[high] as number)) return ys[high] as number;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((xs[middle] as number) <= at) low = middle;
    else high = middle;
  }
  const from = xs[low] as number;
  const share = (at - from) / ((xs[high] as number) - from);
  return (ys[low] as number) + share * ((ys[high] as number) - (ys[low] as number));
}

/** The `FORECAST_QUANTILES` quantiles of equally likely values, in rising order. */
export function quantiles(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const places = sorted.map((_, i) => (i + 0.5) / sorted.length);
  return levels.map((level) => interpolate(level, places, sorted));
}

/**
 * The equally likely times left to a run that has run `elapsed` minutes: those
 * past it. A run that outlived every one of them is taken to end within as
 * long again.
 */
export function pastElapsed(values: readonly number[], elapsed: number): number[] {
  const later = values.filter((value) => value > elapsed);
  return later.length ? later : levels.map((level) => elapsed * (1 + level));
}

/**
 * Kaplan-Meier survival curves pooled from all runs to the run's size, to its
 * task and size, and to its command: each wider group is the prior of the
 * narrower one, worth a few runs. A censored run counts as at risk up to its
 * time and never as ended. Returns quantiles of log minutes.
 */
export function survivalForecast(
  target: ForecastRun,
  done: readonly PastRun[],
  censored: readonly CensoredRun[],
): number[] {
  const times = done.map((run) => logMinutes(run.minutes));
  // The last point takes what the curve leaves unended.
  const grid = [...new Set([...times, logMinutes(0)])].sort((a, b) => a - b);
  grid.push(Math.max(6.5, (grid.at(-1) as number) + 1));
  const groups: [(run: ForecastRun) => boolean, number][] = [
    [() => true, 0],
    [(run) => size(run) === size(target), 8],
    [(run) => size(run) === size(target) && run.task === target.task, 3],
    [(run) => target.command !== undefined && run.command === target.command, 2],
  ];
  let hazard: number[] | undefined;
  for (const [member, worth] of groups) {
    const ended = done.flatMap((run, i) => (member(run) ? [times[i] as number] : []));
    const open = censored.filter(member).map((run) => logMinutes(run.minutes));
    if (hazard && ended.length + open.length === 0) continue;
    const atRisk = [...ended, ...open].sort((a, b) => a - b);
    const dead = new Map<number, number>();
    for (const time of ended) dead.set(time, (dead.get(time) ?? 0) + 1);
    let below = 0;
    const next: number[] = [];
    for (const [g, point] of grid.entries()) {
      while (below < atRisk.length && (atRisk[below] as number) < point) below++;
      const n = atRisk.length - below;
      const d = dead.get(point) ?? 0;
      next.push(
        hazard ? (d + worth * (hazard[g] as number)) / (n + worth) : (d + 0.001) / (n + 0.002),
      );
    }
    hazard = next;
  }
  let surviving = 1;
  const ended = (hazard as number[]).map((h) => {
    surviving *= 1 - Math.min(Math.max(h, 0), 1);
    return 1 - surviving;
  });
  return levels.map((level) => interpolate(level, ended, grid));
}

/**
 * The strengths of the Gaussian process's effects, as logs: all runs, declared
 * size, task, task and size, command, recency within a task and size, likeness
 * of declaration and load, the minutes recency takes to fade, noise, and
 * overlap of step names between runs of one size.
 */
export const PRIOR_STRENGTHS: readonly number[] = [
  1, 0.5, 0.2, 0.3, 0.6, 0.4, 0.3, 60, 0.4, 0.5,
].map(Math.log);
const RECENCY_MINUTES = 7;
const NOISE = 8;
/** The variance of the normal prior that holds each log strength near its start. */
const PRIOR_VARIANCE = 2.25;

type Coded = {
  run: ForecastRun;
  size: string;
  pair: string;
  logMemory: number;
  logCpu: number;
  steps: Set<string>;
};
const code = (run: ForecastRun): Coded => ({
  run,
  size: size(run),
  pair: `${run.task}/${size(run)}`,
  logMemory: Math.log(run.memoryBytes / 1024 ** 3),
  logCpu: Math.log(run.cpu),
  steps: new Set(run.steps),
});

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const step of a) if (b.has(step)) shared++;
  return shared ? shared / (a.size + b.size - shared) : 0;
}

/** Which effects two runs share; each is weighted by its strength. */
function shared(a: Coded, b: Coded) {
  const sameSize = a.size === b.size ? 1 : 0;
  const samePair = a.pair === b.pair ? 1 : 0;
  const sameCommand =
    a === b || (a.run.command !== undefined && a.run.command === b.run.command) ? 1 : 0;
  const likeness = Math.exp(
    -((a.logMemory - b.logMemory) ** 2) / 0.2 -
      (a.logCpu - b.logCpu) ** 2 / 0.5 -
      (a.run.running - b.run.running) ** 2 / 18,
  );
  return {
    sameSize,
    sameTask: a.run.task === b.run.task ? 1 : 0,
    samePair,
    sameCommand,
    likeness,
    apart: Math.abs(a.run.joined - b.run.joined),
    steps: sameSize ? overlap(a.steps, b.steps) : 0,
  };
}

function kernel(strength: readonly number[], a: Coded, b: Coded): number {
  const p = strength as number[];
  const s = shared(a, b);
  return (
    p[0]! +
    p[1]! * s.sameSize +
    p[2]! * s.sameTask +
    p[3]! * s.samePair +
    p[4]! * s.sameCommand +
    (s.samePair ? p[5]! * Math.exp(-s.apart / p[RECENCY_MINUTES]!) : 0) +
    p[6]! * s.likeness +
    p[9]! * s.steps
  );
}

/** Keeps every strength where the matrix stays solvable. */
const bounded = (theta: number) => Math.min(Math.max(theta, -7), 9);

/** The lower Cholesky factor of a symmetric positive matrix, or none. */
async function cholesky(a: Float64Array, n: number, pause: Pause) {
  const l = new Float64Array(n * n);
  let work = 0;
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      let sum = a[i * n + j]!;
      for (let k = 0; k < j; k++) sum -= l[i * n + k]! * l[j * n + k]!;
      if (i === j) {
        if (!(sum > 0)) return undefined;
        l[j * n + j] = Math.sqrt(sum);
      } else l[i * n + j] = sum / l[j * n + j]!;
      work += j;
      if (work > PAUSE_WORK) {
        work = 0;
        await pause();
      }
    }
  }
  return l;
}

function forward(l: Float64Array, n: number, b: ArrayLike<number>): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i]!;
    for (let k = 0; k < i; k++) sum -= l[i * n + k]! * x[k]!;
    x[i] = sum / l[i * n + i]!;
  }
  return x;
}

function backward(l: Float64Array, n: number, b: ArrayLike<number>): Float64Array {
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i]!;
    for (let k = i + 1; k < n; k++) sum -= l[k * n + i]! * x[k]!;
    x[i] = sum / l[i * n + i]!;
  }
  return x;
}

/** The inverse of the factor, each column stored as a row: row `c` is zero before `c`. */
async function inverseColumns(l: Float64Array, n: number, pause: Pause) {
  const u = new Float64Array(n * n);
  let work = 0;
  for (let c = 0; c < n; c++) {
    u[c * n + c] = 1 / l[c * n + c]!;
    for (let i = c + 1; i < n; i++) {
      let sum = 0;
      for (let k = c; k < i; k++) sum -= l[i * n + k]! * u[c * n + k]!;
      u[c * n + i] = sum / l[i * n + i]!;
      work += i - c;
    }
    if (work > PAUSE_WORK) {
      work = 0;
      await pause();
    }
  }
  return u;
}

function matrix(theta: readonly number[], coded: readonly Coded[]): Float64Array {
  const n = coded.length;
  const strength = theta.map(Math.exp);
  const k = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) k[i * n + j] = kernel(strength, coded[i]!, coded[j]!);
    k[i * n + i]! += strength[NOISE]! + 1e-6;
  }
  return k;
}

/** The slope of the negative log marginal likelihood, plus the prior, in each log strength. */
async function slope(
  theta: readonly number[],
  coded: readonly Coded[],
  residual: Float64Array,
  pause: Pause,
): Promise<number[] | undefined> {
  const n = coded.length;
  const l = await cholesky(matrix(theta, coded), n, pause);
  if (!l) return undefined;
  const alpha = backward(l, n, forward(l, n, residual));
  const u = await inverseColumns(l, n, pause);
  const strength = theta.map(Math.exp);
  const slopes = theta.map((value, i) => (value - PRIOR_STRENGTHS[i]!) / PRIOR_VARIANCE);
  let work = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let inverse = 0;
      for (let k = i; k < n; k++) inverse += u[i * n + k]! * u[j * n + k]!;
      // Half the trace over both triangles; the diagonal is counted once.
      const weight = (inverse - alpha[i]! * alpha[j]!) * (i === j ? 0.5 : 1);
      const s = shared(coded[i]!, coded[j]!);
      const fade = s.samePair ? Math.exp(-s.apart / strength[RECENCY_MINUTES]!) : 0;
      slopes[0]! += weight * strength[0]!;
      slopes[1]! += weight * strength[1]! * s.sameSize;
      slopes[2]! += weight * strength[2]! * s.sameTask;
      slopes[3]! += weight * strength[3]! * s.samePair;
      slopes[4]! += weight * strength[4]! * s.sameCommand;
      slopes[5]! += weight * strength[5]! * fade;
      slopes[6]! += weight * strength[6]! * s.likeness;
      slopes[RECENCY_MINUTES]! +=
        weight * strength[5]! * fade * (s.apart / strength[RECENCY_MINUTES]!);
      slopes[9]! += weight * strength[9]! * s.steps;
      if (i === j) slopes[NOISE]! += weight * strength[NOISE]!;
      work += n - i;
    }
    if (work > PAUSE_WORK) {
      work = 0;
      await pause();
    }
  }
  return slopes;
}

/** Adam's steps down that slope, from the strengths the last fit found. */
export async function fitStrengths(
  done: readonly PastRun[],
  start: readonly number[],
  pause: Pause,
): Promise<number[]> {
  const coded = done.map(code);
  const times = done.map((run) => logMinutes(run.minutes));
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const residual = Float64Array.from(times, (time) => time - mean);
  const theta = [...start];
  const first = theta.map(() => 0);
  const second = theta.map(() => 0);
  for (let step = 1; step <= FIT_STEPS; step++) {
    const slopes = await slope(theta, coded, residual, pause);
    if (!slopes) break;
    for (const [i, g] of slopes.entries()) {
      first[i] = 0.8 * first[i]! + 0.2 * g;
      second[i] = 0.99 * second[i]! + 0.01 * g * g;
      const direction = first[i]! / (1 - 0.8 ** step);
      const scale = Math.sqrt(second[i]! / (1 - 0.99 ** step)) + 1e-8;
      theta[i] = bounded(theta[i]! - (FIT_RATE * direction) / scale);
    }
    await pause();
  }
  return theta;
}

type Solved = {
  coded: Coded[];
  strength: number[];
  mean: number;
  factor: Float64Array;
  alpha: Float64Array;
  /** The leave-one-out errors in standard deviations, rising: the range's shape. */
  errors: number[];
};

/**
 * A Gaussian process in log minutes. It keeps its fitted strengths between
 * forecasts and solves its matrix again only when its runs changed.
 */
export class GaussianForecaster {
  private theta: readonly number[] = PRIOR_STRENGTHS;
  private fittedAt = 0;
  private solved: { runs: number; value: Solved | undefined } | undefined;

  constructor(private readonly pause: Pause) {}

  /**
   * `done` is oldest first; `counted` is how many runs have ever ended, which
   * says when the runs changed and when to fit again.
   */
  private async solve(done: readonly PastRun[], counted: number): Promise<Solved | undefined> {
    if (this.solved?.runs === counted) return this.solved.value;
    const recent = done.slice(-FIT_RUNS);
    if (counted >= Math.max(FIT_AFTER_RUNS, this.fittedAt * FIT_GROWTH)) {
      this.theta = await fitStrengths(recent, this.theta, this.pause);
      this.fittedAt = counted;
    }
    const coded = recent.map(code);
    const n = coded.length;
    const times = recent.map((run) => logMinutes(run.minutes));
    const mean = times.reduce((a, b) => a + b, 0) / n;
    const factor = await cholesky(matrix(this.theta, coded), n, this.pause);
    let value: Solved | undefined;
    if (factor) {
      const residual = times.map((time) => time - mean);
      const alpha = backward(factor, n, forward(factor, n, residual));
      const u = await inverseColumns(factor, n, this.pause);
      const errors = Array.from(alpha, (a, i) => {
        let diagonal = 0;
        for (let k = i; k < n; k++) diagonal += u[i * n + k]! ** 2;
        return a / Math.sqrt(diagonal);
      }).sort((a, b) => a - b);
      value = { coded, strength: this.theta.map(Math.exp), mean, factor, alpha, errors };
    }
    this.solved = { runs: counted, value };
    return value;
  }

  /** Quantiles of log minutes, or none where the matrix cannot be solved. */
  async forecast(
    target: ForecastRun,
    done: readonly PastRun[],
    counted: number,
  ): Promise<number[] | undefined> {
    const solved = await this.solve(done, counted);
    if (!solved) return undefined;
    const { coded, strength, mean, factor, alpha, errors } = solved;
    const of = code(target);
    const k = coded.map((other) => kernel(strength, of, other));
    const middle = k.reduce((sum, value, i) => sum + value * alpha[i]!, mean);
    const explained = forward(factor, coded.length, k).reduce((sum, v) => sum + v * v, 0);
    const spread = Math.sqrt(
      Math.max(kernel(strength, of, of) - explained + strength[NOISE]!, 1e-4),
    );
    const places = errors.map((_, i) => (i + 0.5) / errors.length);
    return levels.map((level) => middle + spread * interpolate(level, places, errors));
  }
}

/** Both methods' quantiles as equally likely minutes, each method half of them. */
export async function mixture(
  gaussian: GaussianForecaster,
  target: ForecastRun,
  done: readonly PastRun[],
  censored: readonly CensoredRun[],
  counted: number,
): Promise<number[]> {
  const survival = survivalForecast(target, done, censored);
  const process = await gaussian.forecast(target, done, counted);
  return [...survival, ...(process ?? [])].map(Math.exp);
}

/** A check's times and a run's time outside its checks, both from earlier runs. */
export type CheckHistory = {
  checks: ReadonlyMap<string, readonly number[]>;
  outside: readonly number[];
};
/** A check seen fewer times than this says too little to add up. */
export const CHECK_REPORTS = 3;
const CHECK_DRAWS = 2000;

/** A fixed sequence, so one history gives one forecast. */
function draws(): () => number {
  let state = 0x2545f491;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

/**
 * Equally likely minutes of a run made of `expected` checks: what it already
 * reported in `reported`, a time for each check it still has to run, and a time
 * outside its checks. None where a check still to run was seen too rarely.
 * Checks that run side by side make the time outside them negative, which the
 * longest check bounds.
 */
export function fromChecks(
  expected: readonly string[],
  reported: ReadonlyMap<string, number>,
  history: CheckHistory,
): number[] | undefined {
  const left = expected.filter((name) => !reported.has(name));
  const times = left.map((name) => history.checks.get(name) ?? []);
  if (!expected.length || !history.outside.length) return undefined;
  if (times.some((seen) => seen.length < CHECK_REPORTS)) return undefined;
  const next = draws();
  const pick = (values: readonly number[]) => values[Math.floor(next() * values.length)]!;
  const had = [...reported.values()];
  return Array.from({ length: CHECK_DRAWS }, () => {
    const parts = [...had, ...times.map(pick)];
    const total = parts.reduce((a, b) => a + b, 0) + pick(history.outside);
    return Math.max(total, ...parts, SHORTEST_MINUTES);
  });
}
