import type { Appearance, ShellPreferences } from "@shared/preferences";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The top bar's sound mark moves with the ambient music (docs/ambient-music.md),
 * and rests while its window is parked past a display's edge, as the first
 * mate and crew do (docs/renderer.md, "When the figures can be seen";
 * INF-21934's approved plan: "Yes, stop at once when parked").
 */

/** Each run of a repeating timer shorter than 100 ms on the page: the sound mark's is the only one. */
let paints = 0;
const setRepeating = window.setInterval.bind(window);
window.setInterval = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) => {
  if (ms === undefined || ms >= 100 || typeof handler !== "function")
    return setRepeating(handler, ms, ...rest);
  return setRepeating(
    (...args: unknown[]) => {
      paints += 1;
      (handler as (...a: unknown[]) => void)(...args);
    },
    ms,
    ...rest,
  );
}) as typeof window.setInterval;

async function paintsOverHalfASecond(): Promise<number> {
  const from = paints;
  await new Promise((resolve) => setTimeout(resolve, 500));
  return paints - from;
}

test("the sound mark rests while the window is parked past a display's edge and moves again once it is back", async () => {
  await openSize();
  const home = freshHome();
  const appearance: Appearance = {
    ...(home["inf:settings:appearance:get"] as Appearance),
    ambientMusic: true,
  };
  const preferences = home["inf:shell:preferences"] as ShellPreferences;
  const bridge = fakeBridge(
    subscribed({
      ...home,
      "inf:settings:appearance:get": appearance,
      "inf:shell:preferences": { ...preferences, appearance },
    }),
  );
  await openWindow(bridge);
  await expect.poll(() => paints, { message: "the mark moves with the music" }).toBeGreaterThan(2);

  bridge.push("inf:window:parked", { parked: true });
  expect(document.hidden, "the page while the window is parked").toBe(false);
  expect(await paintsOverHalfASecond(), "paints while the window is parked").toBe(0);

  bridge.push("inf:window:parked", { parked: false });
  expect(await paintsOverHalfASecond(), "paints once the window is back").toBeGreaterThan(2);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
