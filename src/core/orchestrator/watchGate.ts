import type { HostReading } from "../integrations/answerWatch";

/**
 * What every watch on one sign-in keeps beside the connection's rate-limit
 * hold (`LookHolds`, docs/automation.md, "Watches"): no look before the
 * time a host's `x-poll-interval` named, at most `WATCH_LOOKS_AT_ONCE`
 * looks at once, and, with under a fifth of its calls left, one look per
 * watch in `WATCH_SLOW_MS` until the host's reset. The Scheduler asks it
 * before each watch's look and tells it what each answered look's host
 * said. It forgets everything when the app quits.
 */

/** The most looks that go through one sign-in at once, far under GitHub's 100. */
export const WATCH_LOOKS_AT_ONCE = 5;
/** How often a watch looks while its sign-in has under a fifth of its calls left. */
export const WATCH_SLOW_MS = 15 * 60 * 1000;
/** A window with no reset named is taken as the hour a host counts its calls in. */
const WINDOW_MS = 60 * 60 * 1000;

type SignInLooks = {
  /** No look before this time, which the host's poll interval named. */
  until: number;
  /** Until this time each watch looks once in `WATCH_SLOW_MS`. */
  slowUntil: number;
  /** Looks going now. */
  going: number;
  /**
   * Watches turned away for room, since when: the next free places are
   * theirs, so the same watches, first in the list each tick, never take
   * every place.
   */
  owed: Map<string, number>;
};

/** A watch turned away that has not asked again in this long gives up its claim, as a rule gone or paused does. */
const OWED_MS = 5 * 60 * 1000;

/** Why a watch may not look now. */
export type WatchHeld = "waiting" | "slowed" | "busy";

export class WatchGate {
  private readonly signIns = new Map<string, SignInLooks>();
  /** When each watch last started a look, by its rule. */
  private readonly lastLook = new Map<string, number>();

  private of(signIn: string): SignInLooks {
    let state = this.signIns.get(signIn);
    if (!state) {
      state = { until: 0, slowUntil: 0, going: 0, owed: new Map() };
      this.signIns.set(signIn, state);
    }
    return state;
  }

  /** Why the watch `rule` on `signIn` may not look at `now`; undefined when it may. */
  held(signIn: string, rule: string, now: number): WatchHeld | undefined {
    const state = this.signIns.get(signIn);
    if (!state) return undefined;
    if (now < state.until) return "waiting";
    const last = this.lastLook.get(rule);
    if (now < state.slowUntil && last !== undefined && now - last < WATCH_SLOW_MS) return "slowed";
    for (const [owed, since] of state.owed) if (now - since > OWED_MS) state.owed.delete(owed);
    const claimed = state.owed.has(rule) ? 0 : state.owed.size;
    if (state.going + claimed >= WATCH_LOOKS_AT_ONCE) {
      if (!state.owed.has(rule)) state.owed.set(rule, now);
      return "busy";
    }
    return undefined;
  }

  /** A look starts; call only when `held` answered undefined. */
  started(signIn: string, rule: string, now: number): void {
    const state = this.of(signIn);
    state.going += 1;
    state.owed.delete(rule);
    this.lastLook.set(rule, now);
  }

  /** A look ended, however it ended. */
  ended(signIn: string): void {
    const state = this.of(signIn);
    state.going = Math.max(0, state.going - 1);
  }

  /** A look answered, with what the host said of its limits beside the answer. */
  answered(signIn: string, reading: HostReading | undefined, now: number): void {
    const state = this.of(signIn);
    if (reading?.waitUntil !== undefined) state.until = Math.max(state.until, reading.waitUntil);
    const { remaining, limit } = reading ?? {};
    if (reading?.low || (remaining !== undefined && limit !== undefined && remaining * 5 < limit))
      state.slowUntil = Math.max(state.slowUntil, reading?.resetAt ?? now + WINDOW_MS);
  }

  /** Forget a rule that is gone. */
  forget(rule: string): void {
    this.lastLook.delete(rule);
    for (const state of this.signIns.values()) state.owed.delete(rule);
  }
}
