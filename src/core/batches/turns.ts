import { AsyncLocalStorage } from "node:async_hooks";
import { formatDurationShort } from "@shared/quotaSignals";
import { BATCH_TURN_WORDS, type TurnBehind } from "./words";

/**
 * How long a write a crewmate's request asked for may wait for its turn before it leaves the
 * queue unrun (INF-17002): well inside the home's five-minute limit on the request, so the
 * crewmate hears that nothing was recorded rather than that it may have been.
 */
export const CREW_WRITE_TURN_MS = 2 * 60_000;

/**
 * The work that takes a turn at a project's batch record (docs/forge.md, "Batches of your
 * own"). Writes go ahead of every waiting pass and job, in the order they were asked.
 */
export type TurnKind =
  /** One step of the line and batch: at most one waits per project. */
  | "pass"
  /** Work the app started beside the passes, such as an early run with a held batch's fix. */
  | "job"
  /** A change to the record someone waits on, such as the captain's approval joining the line. */
  | "write"
  /**
   * A write a crewmate's request asked for: inside that request it leaves the queue unrun once
   * it has waited `CREW_WRITE_TURN_MS`, or once the home gave up on the request.
   */
  | "crew";

/** The crewmate request a turn is asked inside (`currentRequest`, src/core/session/requestLimit.ts). */
export type TurnRequest = {
  /** Names the request's step; naming one is progress on it. */
  step: (step: string) => void;
  /** Aborts once the home gave up on the request. */
  signal: AbortSignal;
};

export type BatchTurnsOptions = {
  now: () => number;
  /** A project's name, as a waiting step names it. */
  name: (repoId: string) => string;
  /** The crewmate request running now, if any. Absent, no turn is inside one. */
  request?: () => TurnRequest | undefined;
  /** A cancellable timer for deterministic checks; absent, `setTimeout`. */
  schedule?: (ms: number, run: () => void) => () => void;
};

type Turn = { kind: TurnKind; taskId?: string | undefined; start: () => Promise<void> };

type Line = {
  running?: { kind: TurnKind; taskId?: string | undefined; since: number };
  writes: Turn[];
  /** Passes and jobs, in the order they were asked; the waiting pass moves to the back when asked again. */
  others: Turn[];
  pass?: { turn: Turn; done: Promise<void> };
};

/** A pass at least this long writes each of its phases' times to the app's log (INF-17002). */
export const SLOW_PASS_MS = 60_000;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * Times the phases of one pass: `lap` closes the phase running since the last lap, and `end`
 * writes one line naming every phase's time once the whole pass took `SLOW_PASS_MS` or more.
 */
export function passPhases(repoId: string, now: () => number) {
  const started = now();
  let at = started;
  const times: string[] = [];
  return {
    lap(phase: string): void {
      const time = now();
      times.push(`${phase} ${seconds(time - at)}`);
      at = time;
    },
    end(): void {
      const took = now() - started;
      if (took >= SLOW_PASS_MS)
        console.warn(`[batches] ${repoId}: a pass took ${seconds(took)}: ${times.join(", ")}`);
    },
  };
}

/** A crewmate's write that left the line unrun; its words say nothing of it was recorded. */
export class BatchTurnDropped extends Error {}

function scheduleTimeout(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * Each project's batch record has one turn at a time: a pass carries the record it read
 * through its work where the project lives and saves what it derived, so a change written
 * beside it would be lost at that save. A pass on a large held batch can run for minutes, so
 * a write waits only for the turn running now, never behind passes asked for meanwhile.
 *
 * A waiting turn starts from the end of the turn before it, so each one's work runs in the
 * async context of its own ask (`inAsk`): otherwise it would run in the context of whoever
 * began the busy stretch, inside that crewmate request's limit, whose signal the host's calls
 * join (`requestAbort`), and whose `currentRequest` a later write would read.
 */
export class BatchTurns {
  private readonly lines = new Map<string, Line>();

  constructor(private readonly options: BatchTurnsOptions) {}

  /** Whether a turn at the project's record runs or waits now. */
  busy(repoId: string): boolean {
    return this.lines.has(repoId);
  }

  /**
   * A turn for `work` of `kind`; answers what it answered, or why a crew write left unrun.
   * `taskId` is the task a write may put in the record: a write that can add one always names
   * it, since `writing` answers a later ask for that task from it.
   */
  take<T>(
    repoId: string,
    kind: Exclude<TurnKind, "pass">,
    work: () => Promise<T>,
    taskId?: string,
  ): Promise<T> {
    const line = this.line(repoId);
    const request = this.options.request?.();
    const inAsk = AsyncLocalStorage.snapshot();
    return new Promise<T>((resolve, reject) => {
      let release = () => {};
      const turn: Turn = {
        kind,
        taskId,
        start: () => {
          release();
          if (kind !== "job") request?.step(BATCH_TURN_WORDS.recording(this.options.name(repoId)));
          return Promise.resolve()
            .then(() => inAsk(work))
            .then(resolve, reject);
        },
      };
      const queue = kind === "job" ? line.others : line.writes;
      queue.push(turn);
      const running = line.running;
      if (running && request && kind !== "job") {
        const behind = this.behind(repoId, running, line.writes.length - 1);
        request.step(BATCH_TURN_WORDS.waiting(behind));
        if (kind === "crew") {
          const drop = () => {
            const at = queue.indexOf(turn);
            if (at < 0) return;
            queue.splice(at, 1);
            release();
            reject(new BatchTurnDropped(BATCH_TURN_WORDS.dropped(behind, CREW_WRITE_TURN_MS)));
          };
          const cancel = (this.options.schedule ?? scheduleTimeout)(CREW_WRITE_TURN_MS, drop);
          request.signal.addEventListener("abort", drop, { once: true });
          release = () => {
            cancel();
            request.signal.removeEventListener("abort", drop);
          };
          if (request.signal.aborted) drop();
        }
      }
      this.next(repoId);
    });
  }

  /**
   * A pass of `work`, the project's one step. A pass asked for while one waits joins it,
   * and that one moves behind every job asked for since, so it still starts after the latest
   * ask; a pass asked for while one runs waits to run after it.
   */
  pass(repoId: string, work: () => Promise<void>): Promise<void> {
    const line = this.line(repoId);
    const waiting = line.pass;
    if (waiting) {
      line.others.splice(line.others.indexOf(waiting.turn), 1);
      line.others.push(waiting.turn);
      return waiting.done;
    }
    const inAsk = AsyncLocalStorage.snapshot();
    let start: () => Promise<void> = () => Promise.resolve();
    const done = new Promise<void>((resolve, reject) => {
      start = () =>
        Promise.resolve()
          .then(() => inAsk(work))
          .then(resolve, reject);
    });
    const turn: Turn = {
      kind: "pass",
      start: () => {
        if (line.pass?.turn === turn) line.pass = undefined;
        return start();
      },
    };
    line.others.push(turn);
    line.pass = { turn, done };
    this.next(repoId);
    return done;
  }

  /** Whether a write that may put `taskId` in the project's record waits its turn or runs now. */
  writing(repoId: string, taskId: string): boolean {
    const line = this.lines.get(repoId);
    return (
      line?.running?.taskId === taskId ||
      (line?.writes.some((turn) => turn.taskId === taskId) ?? false)
    );
  }

  private line(repoId: string): Line {
    const known = this.lines.get(repoId);
    if (known) return known;
    const line: Line = { writes: [], others: [] };
    this.lines.set(repoId, line);
    return line;
  }

  private next(repoId: string): void {
    const line = this.lines.get(repoId);
    if (!line || line.running) return;
    const turn = line.writes.shift() ?? line.others.shift();
    if (!turn) {
      this.lines.delete(repoId);
      return;
    }
    line.running = { kind: turn.kind, taskId: turn.taskId, since: this.options.now() };
    void turn.start().then(() => {
      line.running = undefined;
      this.next(repoId);
    });
  }

  /** What a write waits behind, as its step and a dropped write's answer name it. */
  private behind(
    repoId: string,
    running: { kind: TurnKind; since: number },
    ahead: number,
  ): TurnBehind {
    const ms = Math.max(0, this.options.now() - running.since);
    return {
      project: this.options.name(repoId),
      kind: running.kind,
      ran: ms < 60_000 ? `${Math.floor(ms / 1000)}s` : formatDurationShort(ms),
      ahead,
    };
  }
}
