import type { Card } from "@shared/cards";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { characters, firstmateIdle, nearCrew } from "./crew";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, shownEntry, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The first mate and the crew draw 60 frames a second while they can be
 * seen and do no frame work while they cannot (docs/renderer.md, "When the
 * figures can be seen"). The captain: "keep 60fps but when window is not
 * visible then we should pause the work". Chromium marks the page hidden
 * for a minimized, hidden or covered window or one on another Space; the
 * main process reports a locked screen, a sleeping display or a screen
 * saver as nobody present; and the figures stop once they have faded
 * behind the card stack, where their state name still follows the first
 * mate. While the page is hidden or the figures are behind the stack each
 * canvas gives back its pixels and draws again in the first frame it is seen
 * (INF-15579's approved plan, part hidden-figures); while nobody is present
 * alone the pictures stay, as the page is still drawn on screen. A window
 * parked past a display's edge, as AeroSpace leaves it, keeps its page
 * visible, so the main process reports that too and the figures stop
 * (INF-21934's approved plan: "Yes, stop at once when parked").
 */

const TITLE = "Nightly backup";

/** Every animation frame the page runs, and those in which each figure drew on its canvas. */
const frames = { count: 0, firstmate: 0, crew: 0 };
const drew = new Set<"firstmate" | "crew">();
/** Every drawing each figure starts, inside an animation frame or not. */
const drawings = { firstmate: 0, crew: 0 };
const context = CanvasRenderingContext2D.prototype;
const setTransform = context.setTransform;
// Both figures set their canvas's transform before each frame's drawing.
context.setTransform = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
  const canvas = this.canvas as HTMLCanvasElement;
  if (canvas.hasAttribute("data-crew-layer")) {
    drew.add("crew");
    drawings.crew += 1;
  } else if (canvas.getAttribute("aria-label")?.startsWith("First mate - ")) {
    drew.add("firstmate");
    drawings.firstmate += 1;
  }
  return Reflect.apply(setTransform, this, args);
} as typeof setTransform;
const requestFrame = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) =>
  requestFrame((time) => {
    drew.clear();
    frames.count += 1;
    callback(time);
    if (drew.has("firstmate")) frames.firstmate += 1;
    if (drew.has("crew")) frames.crew += 1;
  });

/** Resolves once the page has run `count` more animation frames, counted outside the figures' tally. */
function pageFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const next = (left: number) => (left === 0 ? resolve() : requestFrame(() => next(left - 1)));
    next(count);
  });
}

/**
 * Both figures drew on most of the 60 frames a second they are due, over a
 * window that holds 30 of them at any display rate: at least 30 page frames,
 * since a loaded machine runs fewer than 60 a second and a figure draws on
 * each, and at least half a second, since a faster display runs frames
 * between the due ones.
 */
async function bothDraw(when: string): Promise<void> {
  const from = { ...frames };
  const start = performance.now();
  await pageFrames(30);
  while (performance.now() - start < 500) await pageFrames(1);
  expect(frames.firstmate - from.firstmate, `first mate's frames ${when}`).toBeGreaterThan(15);
  expect(frames.crew - from.crew, `crew's frames ${when}`).toBeGreaterThan(15);
}

/** The page ran no animation frames at all over half a second, after a moment for a frame already asked for to run. */
async function noFrames(when: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const from = frames.count;
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(frames.count - from, `frames ${when}`).toBe(0);
}

/** Resolves once the first mate's fade has ended and the frame its end asks for has run. */
async function fadedIn(): Promise<void> {
  const frame = document.querySelector("[data-character-frame]");
  if (!frame) throw new Error("The home drew no first mate");
  await Promise.all(frame.getAnimations().map((animation) => animation.finished));
  await pageFrames(2);
}

/** Chromium's report of a window nobody can see, as a minimized or covered window's page reads it. */
function pageHidden(hidden: boolean): void {
  if (hidden) Object.defineProperty(document, "hidden", { value: true, configurable: true });
  else Reflect.deleteProperty(document, "hidden");
  document.dispatchEvent(new Event("visibilitychange"));
}

const label = () => characters()[0]?.getAttribute("aria-label");

/** The three figure canvases: the first mate's and the crew's far and near layers. */
function figureCanvases(): HTMLCanvasElement[] {
  const far = document.querySelector<HTMLCanvasElement>('canvas[data-crew-layer="far"]');
  if (!far) throw new Error("The stage drew no far crew layer");
  return [...characters(), far, nearCrew()];
}

/** Each figure canvas's backing size, as `width x height`. */
const backings = () => figureCanvases().map((canvas) => `${canvas.width}x${canvas.height}`);

/** Whether a canvas holds any ink. */
function inked(canvas: HTMLCanvasElement): boolean {
  if (canvas.width === 0 || canvas.height === 0) return false;
  const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
  return pixels?.some((value, i) => i % 4 === 3 && value > 0) ?? false;
}

/**
 * Behind the stack or on a hidden page each figure gives back its canvas's
 * pixels, keeping its CSS
 * size, so the layout stays where it was.
 */
function picturesGivenBack(when: string): void {
  expect(backings(), `backings ${when}`).toEqual(["0x0", "0x0", "0x0"]);
  for (const canvas of figureCanvases())
    expect(canvas.clientWidth, `a given-back canvas keeps its size ${when}`).toBeGreaterThan(0);
}

/**
 * Each figure canvas holds a whole picture: a backing of its CSS size at the
 * page's pixel ratio, the first mate's with ink. This home runs no crewmate,
 * so the crew's layers are sized but hold no ink.
 */
function picturesDrawn(when: string): void {
  const ratio = window.devicePixelRatio || 1;
  for (const canvas of figureCanvases()) {
    expect(canvas.width, `backing width ${when}`).toBe(Math.round(canvas.clientWidth * ratio));
    expect(canvas.height, `backing height ${when}`).toBe(Math.round(canvas.clientHeight * ratio));
  }
  const [firstmate] = figureCanvases();
  expect(firstmate && inked(firstmate), `the first mate's picture ${when}`).toBe(true);
}

test("the figures draw while they can be seen and run no frames while the page is hidden, the window is parked, nobody is present or a card covers them", async () => {
  const home = await seededHome({ title: TITLE });
  const saved = home["inf:cards:list"] as Card[];
  const bridge = fakeBridge(subscribed({ ...home, "inf:cards:list": [] }));
  answerStack(bridge, { ...home, "inf:cards:list": saved });
  // A computer that tells presence is asked how long nobody has touched it.
  bridge.answer("inf:window:idle", { seconds: 0 });
  await openSize();
  await openWindow(bridge);
  await firstmateIdle();
  nearCrew();

  // Section: shown, both loops draw.
  await bothDraw("while shown");

  // Section: the page hidden, as Chromium reads a minimized, hidden or covered window.
  picturesDrawn("while shown");
  pageHidden(true);
  await noFrames("while the page is hidden");
  picturesGivenBack("while the page is hidden");
  // The first frame the page runs once shown draws both figures before it
  // paints: this frame was asked for after the loops', so it runs after them.
  pageHidden(false);
  await pageFrames(1);
  picturesDrawn("in the first frame the page shows");
  await bothDraw("once the page shows again");

  // Section: the window parked past the display's edge, as main reports it.
  // Chromium still calls the page visible, and the window can be back on the
  // display before the page hears of it, so the pictures stay.
  bridge.push("inf:window:parked", { parked: true });
  await noFrames("while the window is parked");
  expect(document.hidden, "the page while the window is parked").toBe(false);
  picturesDrawn("while the window is parked");
  bridge.push("inf:window:parked", { parked: false });
  await bothDraw("once the window is back on the display");

  // Section: nobody present, as main reports a locked screen or a sleeping display.
  bridge.push("inf:window:presence", { away: true, watched: true });
  await noFrames("while nobody is present");
  // The page is still drawn on screen while nobody is present, and the
  // presence reading can reach it after someone is back, so the pictures stay.
  picturesDrawn("while nobody is present");
  // A page hidden and shown again while nobody is present: its canvases were
  // given back, so they draw once, with no frames, as the page shows.
  pageHidden(true);
  await expect
    .poll(backings, { message: "the figures give back their pixels as the page hides" })
    .toEqual(["0x0", "0x0", "0x0"]);
  picturesGivenBack("while the page is hidden and nobody is present");
  pageHidden(false);
  await expect
    .poll(backings, { message: "the figures draw once as the page shows to nobody" })
    .not.toContain("0x0");
  picturesDrawn("once the page shows while nobody is present");
  await noFrames("once the page shows while nobody is present");
  bridge.push("inf:window:presence", { away: false, watched: true });
  await bothDraw("once someone is back");

  // Section: a card on the stack; once the figures have faded behind it, no frames.
  bridge.push("inf:cards", saved);
  await expect.poll(() => shownEntry()).not.toBeNull();
  await stageAtRest();
  await noFrames("behind the card stack");
  picturesGivenBack("behind the card stack");

  // Behind the stack the state name still follows the first mate's turn.
  bridge.push("inf:events", [{ type: "firstmate_state", busy: true }]);
  await expect
    .poll(label, { message: "a turn starts behind the stack" })
    .toBe("First mate - working");
  bridge.push("inf:events", [{ type: "firstmate_state", busy: false }]);
  await expect.poll(label, { message: "the turn ends behind the stack" }).toBe("First mate - idle");
  // An emote plays out on its own clock: its name shows, then idle once its time is up.
  bridge.push("inf:events", [{ type: "firstmate_emote", emote: "celebrate" }]);
  await expect
    .poll(label, { message: "an emote starts behind the stack" })
    .toBe("First mate - celebrate");
  await expect
    .poll(label, { message: "the emote ends behind the stack", timeout: 10_000 })
    .toBe("First mate - idle");
  await noFrames("after the turn behind the stack");

  // Section: Settings and back with the card still up. The figures mount
  // again behind the stack, keep their label current, hold no picture and
  // run no frames.
  const before = { ...drawings };
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await expect.poll(() => characters().length, { message: "Settings replaces the home" }).toBe(0);
  await userEvent.click(page.getByRole("button", { name: "Back", exact: true }));
  await expect.poll(() => characters().length, { message: "the home is back" }).toBe(1);
  await expect.poll(() => shownEntry()).not.toBeNull();
  await firstmateIdle(5_000);
  await noFrames("behind the stack after coming back from Settings");
  expect(drawings, "nothing drew behind the stack after coming back from Settings").toEqual(before);
  picturesGivenBack("behind the stack after coming back from Settings");

  // Section: the card leaves and both figures draw again.
  bridge.push("inf:cards", []);
  await expect.poll(() => shownEntry()).toBeNull();
  await expect
    .poll(backings, { message: "the figures size their canvases again" })
    .not.toContain("0x0");
  picturesDrawn("once the card leaves");
  await bothDraw("once the card leaves");

  // Section: a card answered elsewhere, such as from a phone, while nobody is
  // present at this computer. The figures were given back behind the stack,
  // so they draw once as the card leaves and run no frames.
  bridge.push("inf:cards", saved);
  await expect.poll(() => shownEntry()).not.toBeNull();
  await stageAtRest();
  await noFrames("behind the card stack again");
  picturesGivenBack("behind the card stack again");
  bridge.push("inf:window:presence", { away: true, watched: true });
  bridge.push("inf:cards", []);
  await expect.poll(() => shownEntry()).toBeNull();
  await expect
    .poll(backings, { message: "the figures draw once as the card leaves while nobody is present" })
    .not.toContain("0x0");
  picturesDrawn("once the card leaves while nobody is present");
  // The first mate fades back in as the card leaves; the fade's end asks the
  // window's focus guard for a frame of its own, so the count starts after it.
  await fadedIn();
  await noFrames("once the card leaves while nobody is present");
  bridge.push("inf:window:presence", { away: false, watched: true });
  await bothDraw("once someone is back after the card left");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
}, 60_000);
