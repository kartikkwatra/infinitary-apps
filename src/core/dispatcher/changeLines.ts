import type { ActionActor, ActionName } from "@shared/actions";
import type { CoreInvokeChannel } from "@shared/ipc";
import { sayHold } from "../orchestrator/commandHolds";
import { LOCAL_MACHINE_ID } from "../session/session";
import { ChangeTurn, duringChange } from "../storage/changeTurns";
import { changeThere, requestTarget } from "./accountHandlers";

/**
 * How long one change keeps its line from the next while it has no answer: a
 * physical limit. It matches how long a command keeps the first mate's turn,
 * and a change that is only slow still finishes and saves.
 */
export const CHANGE_LINE_LIMIT_MS = 2 * 60_000;

/** Runs that ask a provider or other computers and save no setting: they wait in no line. */
const SAVES_NO_SETTING: ReadonlySet<string> = new Set<CoreInvokeChannel>([
  "inf:quota:refresh",
  "inf:models:check",
]);

/** Changes that wait on one computer, with the argument that names it (`requestTarget`). */
const WAITS_ON_DEVICE: Partial<Record<CoreInvokeChannel, number>> = {
  "inf:devices:remove": 0,
  "inf:devices:restart": 0,
  "inf:devices:set-scheduler": 0,
  "inf:devices:tailscale:set": 0,
  "inf:accounts:use-saved-reset": 1,
};
/** Changes that ask every computer in reach: any one may be silent, so each kind has a line. */
const ASKS_EVERY_COMPUTER: ReadonlySet<string> = new Set<CoreInvokeChannel>([
  "inf:retention:delete-outside",
  "inf:retention:kept-files:set",
]);
/** Changes that run a kept job's own command, on the computer that keeps it. */
const RUNS_KEPT_JOB: ReadonlySet<string> = new Set<CoreInvokeChannel>([
  "inf:automation:kept-check",
  "inf:automation:kept-remove",
]);

/**
 * The line a change waits in. Each computer has one for the changes it must
 * answer, so one that is slow or silent holds no other computer's changes.
 */
function lineOf(channel: CoreInvokeChannel, rawArgs: unknown): string {
  const args: readonly unknown[] = Array.isArray(rawArgs) ? rawArgs : [];
  if (RUNS_KEPT_JOB.has(channel)) return `kept-job:${String(args[0])}`;
  if (ASKS_EVERY_COMPUTER.has(channel)) return channel;
  const index = WAITS_ON_DEVICE[channel];
  const device = index === undefined ? changeThere(channel, args) : requestTarget(args[index]);
  return device ?? LOCAL_MACHINE_ID;
}

/** One change as its line knows it. */
export type LinedChange = {
  /** Its catalog action, as the first mate names it. */
  action: string;
  /** The other computer it asks, by the name its row shows; read only when a wait is described. */
  computer?: () => string | undefined;
  /** Aborted once the call that asked for the change was given up. */
  signal?: AbortSignal;
};

/**
 * The lines setting changes wait in: one change of a line runs at a time, in
 * the order asked, so each reads what the one before it saved. A change past
 * `CHANGE_LINE_LIMIT_MS` lets the next one start and goes on beside it, its
 * late save checked by `ChangeTurn`. One whose call was given up before its
 * turn never runs.
 */
export class ChangeLines {
  /** Each line's end: resolves once the last change in it ended or let go. */
  private readonly ends = new Map<string, Promise<void>>();
  private readonly holding = new Map<string, { change: LinedChange; since: number }>();

  /** `nameOf` names another computer by its line, and gives none for any other line. */
  constructor(private readonly nameOf: (line: string) => string | undefined) {}

  /** Runs one catalog change in its line (`lineOf`), or at once when it saves no setting. */
  ask<T>(
    channel: CoreInvokeChannel,
    rawArgs: unknown,
    action: ActionName,
    actor: ActionActor | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    if (SAVES_NO_SETTING.has(channel)) return work();
    const line = lineOf(channel, rawArgs);
    const signal = actor?.kind === "firstmate" ? actor.signal : undefined;
    return this.run(
      line,
      { action, computer: () => this.nameOf(line), ...(signal ? { signal } : {}) },
      work,
    );
  }

  run<T>(line: string, change: LinedChange, work: () => Promise<T>): Promise<T> {
    const { signal } = change;
    const before = this.ends.get(line) ?? Promise.resolve();
    let free = () => {};
    const freed = new Promise<void>((resolve) => {
      free = resolve;
    });
    this.ends.set(line, freed);
    void freed.then(() => {
      if (this.ends.get(line) === freed) this.ends.delete(line);
    });
    if (signal) sayHold(signal, () => this.behind(line));
    return new Promise<T>((resolve, reject) => {
      let dropped = false;
      const drop = () => {
        dropped = true;
        reject(
          new Error(
            // i18n-exempt: served to the first mate in English
            "This change was given up while it waited behind an earlier one, so it was not run and nothing was changed.",
          ),
        );
      };
      if (signal?.aborted) drop();
      else signal?.addEventListener("abort", drop, { once: true });
      void before.then(() => {
        signal?.removeEventListener("abort", drop);
        if (dropped) return free();
        this.start(line, change, work, free).then(resolve, reject);
      });
    });
  }

  private async start<T>(
    line: string,
    change: LinedChange,
    work: () => Promise<T>,
    free: () => void,
  ): Promise<T> {
    const turn = new ChangeTurn();
    const holder = { change, since: Date.now() };
    this.holding.set(line, holder);
    const leave = () => {
      if (this.holding.get(line) === holder) this.holding.delete(line);
      free();
    };
    const limit = setTimeout(() => {
      turn.letGo();
      leave();
    }, CHANGE_LINE_LIMIT_MS);
    const { signal, computer } = change;
    if (signal)
      sayHold(signal, () => {
        const name = computer?.();
        // i18n-exempt: served to the first mate in English
        return name ? `It waits for ${name} to answer.` : undefined;
      });
    try {
      return await duringChange(turn, work);
    } finally {
      clearTimeout(limit);
      turn.end();
      leave();
      if (signal) sayHold(signal, () => undefined);
    }
  }

  private behind(line: string): string | undefined {
    const ahead = this.holding.get(line);
    if (!ahead) return undefined;
    const seconds = Math.round((Date.now() - ahead.since) / 1000);
    const { action, computer } = ahead.change;
    const name = computer?.();
    // i18n-exempt: served to the first mate in English
    return `It has changed nothing yet: it waits its turn behind an earlier change, ${action}${name ? ` on ${name}` : ""}, which has had no answer for ${seconds} seconds.`;
  }
}
