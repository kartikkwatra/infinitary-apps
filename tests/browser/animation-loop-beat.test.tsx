import type { DeviceView } from "@shared/devices";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { crewPlaneCounts, firstmateIdle, nearCrew } from "./crew";
import { seededHome, subscribed } from "./freshHome";
import { openWindow } from "./window";

/**
 * The first mate and the crew draw in the same display refreshes, 60 a second
 * on a 120 Hz display, and in every refresh a zoom moves the crew's view
 * (docs/renderer.md, "When the figures can be seen"). The captain: "keep
 * 60fps"; INF-21934's approved plan has both figures share the beat, since
 * macOS blends the window again for a refresh either of them draws in.
 *
 * Data: 48 idle crew seeded on this computer through the core's own task
 * store, beside one paired work computer, in the smallest window: the view
 * zooms only where the scene is larger than its window. The refreshes are
 * this file's own once the window is at rest, 1/120 of a second apart, so a
 * busy machine runs the same ones.
 */

const CREW = 48;
const PEER: DeviceView = {
  id: "mini",
  kind: "mac",
  name: "Mac mini",
  pairedAt: 1_700_000_000_000,
  onThisMac: false,
  inReach: true,
  seenAt: 1_700_000_100_000,
  tasks: 0,
  runs: [],
};

type Figure = "firstmate" | "crew";
const drew = new Set<Figure>();
const context = CanvasRenderingContext2D.prototype;
const setTransform = context.setTransform;
// Both figures set their canvas's transform before each frame's drawing.
context.setTransform = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
  const canvas = this.canvas as HTMLCanvasElement;
  if (canvas.hasAttribute("data-crew-layer")) drew.add("crew");
  else if (canvas.getAttribute("aria-label")?.startsWith("First mate - ")) drew.add("firstmate");
  return Reflect.apply(setTransform, this, args);
} as typeof setTransform;

const REFRESH_MS = 1000 / 120;
let waiting = new Map<number, FrameRequestCallback>();
let due = new Map<number, FrameRequestCallback>();
let lastId = 0;
let ownRefreshes = false;
const displayFrame = window.requestAnimationFrame.bind(window);

function refresh(now: number): void {
  due = waiting;
  waiting = new Map();
  // A callback canceled by an earlier one in the same refresh never runs.
  for (const callback of due.values()) callback(now);
}
const followDisplay = (now: number): void => {
  if (ownRefreshes) return;
  refresh(now);
  displayFrame(followDisplay);
};
window.requestAnimationFrame = (callback) => {
  waiting.set(++lastId, callback);
  return lastId;
};
window.cancelAnimationFrame = (id) => {
  waiting.delete(id);
  due.delete(id);
};
displayFrame(followDisplay);

/** What each of `count` refreshes in a row drew, `before` run ahead of each. */
function refreshes(from: number, count: number, before: () => void = () => undefined): string[] {
  return Array.from({ length: count }, (_, i) => {
    before();
    drew.clear();
    refresh(from + i * REFRESH_MS);
    return [...drew].sort().join(" and ") || "nothing";
  });
}

test("the figures draw together in every second refresh at 120 Hz, and in every one while the view zooms", async () => {
  const bridge = fakeBridge(subscribed(await seededHome({ crew: CREW })));
  bridge.answer("inf:devices:list", () => [PEER]);
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await openWindow(bridge);
  await firstmateIdle();
  await expect
    .poll(async () => (await crewPlaneCounts()).reduce((sum, n) => sum + n, 0))
    .toBe(CREW);
  const formation = document.querySelector<HTMLElement>("[data-crew-formation]");
  const scale = () =>
    (formation?.getBoundingClientRect().width ?? 0) / (formation?.offsetWidth ?? 1);
  await expect.poll(scale, { message: "the scene is larger than its window" }).toBeLessThan(0.9);

  ownRefreshes = true;
  const start = performance.now() + 1000;
  const BOTH = "crew and firstmate";
  expect(refreshes(start, 12), "at rest").toEqual(
    Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? BOTH : "nothing")),
  );

  const { left, top, width, height } = nearCrew().getBoundingClientRect();
  const zoomIn = () =>
    nearCrew().dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -1,
        ctrlKey: true,
        clientX: left + width / 2,
        clientY: top + height / 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  expect(refreshes(start + 12 * REFRESH_MS, 12, zoomIn), "while the view zooms").toEqual(
    new Array(12).fill(BOTH),
  );
});
