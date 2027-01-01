import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renewWhileSeen, type Seen } from "./renewWhileSeen";

const MS = 1_000;
const EVENTS = ["hide", "show", "lock", "unlock", "half", "whole", "stop"] as const;
type Step = (typeof EVENTS)[number];
/** Every order of up to this many steps, from a window that starts shown or hidden. */
const BOUND = 5;

function* orders(length: number): Generator<Step[]> {
  if (length === 0) return yield [];
  for (const rest of orders(length - 1)) for (const step of EVENTS) yield [...rest, step];
}

/** A window that is hidden and locked apart, and tells of every report, one that changes nothing included. */
function fakeWindow(hidden: boolean) {
  const listeners = new Set<() => void>();
  const facts = { hidden, locked: false };
  const seen: Seen = {
    now: () => !facts.hidden && !facts.locked,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const tell = (change: Partial<typeof facts>) => {
    Object.assign(facts, change);
    for (const listener of listeners) listener();
  };
  return { seen, tell, listeners };
}

/** The asks an order makes by the rule alone, in halves of a renewal since the window was last seen. */
function askedByRule(order: readonly Step[], startsHidden: boolean): number[] {
  let hidden = startsHidden;
  let locked = false;
  let stopped = false;
  let halvesSeen = 0;
  let asks = 0;
  return order.map((step) => {
    const before = !hidden && !locked;
    if (step === "stop") stopped = true;
    if (step === "hide") hidden = true;
    if (step === "show") hidden = false;
    if (step === "lock") locked = true;
    if (step === "unlock") locked = false;
    const now = !hidden && !locked;
    if (now && !before) {
      halvesSeen = 0;
      if (!stopped) asks += 1;
    }
    for (let half = step === "half" ? 1 : step === "whole" ? 2 : 0; half > 0; half -= 1) {
      if (!now || stopped) continue;
      halvesSeen += 1;
      if (halvesSeen % 2 === 0) asks += 1;
    }
    return asks;
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// Intent (INF-10069, the captain: "when window is not visible then we should pause the work"):
// in every order of being hidden, shown, locked, unlocked and time passing, nothing asks while the
// window cannot be seen, it asks at once when it can again, and each renewal after that, once.
it(`asks only while seen, at once when seen again, in every order of up to ${BOUND} steps`, () => {
  let checked = 0;
  const wrong: string[] = [];
  for (const startsHidden of [false, true]) {
    for (const order of orders(BOUND)) {
      const { seen, tell, listeners } = fakeWindow(startsHidden);
      let asks = 0;
      const stop = renewWhileSeen(
        seen,
        () => {
          asks += 1;
        },
        MS,
      );
      const run: Record<Step, () => void> = {
        hide: () => tell({ hidden: true }),
        show: () => tell({ hidden: false }),
        lock: () => tell({ locked: true }),
        unlock: () => tell({ locked: false }),
        half: () => vi.advanceTimersByTime(MS / 2),
        whole: () => vi.advanceTimersByTime(MS),
        stop,
      };
      const asked = order.map((step) => {
        run[step]();
        return asks;
      });
      stop();
      const expected = askedByRule(order, startsHidden);
      if (String(asked) !== String(expected) || listeners.size > 0 || vi.getTimerCount() > 0)
        wrong.push(
          `${startsHidden ? "hidden" : "shown"} ${order.join(" ")}: ${asked}, not ${expected}`,
        );
      // A timer one order leaves behind would run through every later one.
      vi.clearAllTimers();
      checked += 1;
    }
  }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(checked).toBe(2 * EVENTS.length ** BOUND);
});
