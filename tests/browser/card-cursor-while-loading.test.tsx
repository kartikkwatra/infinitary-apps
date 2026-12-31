import { flushSync } from "react-dom";
import { expect, onTestFinished, test } from "vitest";
import { userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { command, cursorChar, cursorDrawn, openVimWindow, strip } from "./cardVisual";
import { bodyDrawn, cardBodyFrame, inShown, stageAtRest } from "./stack";

/**
 * INF-19852: a key pressed while a card's body still loads leaves the cursor
 * and its strip of keys both shown. `card-cursor.spec.ts` failed once with
 * the cursor and no strip, when the frame's own `load` came after the key,
 * and once with no cursor, as a key pressed before the body is ready leaves.
 * The window hears a frame's words and its `load` a moment apart, in an order
 * a busy computer changes, so each section holds the real one back until its
 * key is pressed.
 */

const FIRST = "Schedule the nightly export";
const NEXT = "Schedule the weekly export";

/** Keeps every frame's `load` from the window until `arrive` hands it on. */
function lateLoads() {
  const waiting = new Set<EventTarget>();
  const hold = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof HTMLIFrameElement)) return;
    event.stopImmediatePropagation();
    waiting.add(event.target);
  };
  document.addEventListener("load", hold, true);
  onTestFinished(() => document.removeEventListener("load", hold, true));
  return async (frame: HTMLIFrameElement) => {
    await expect.poll(() => waiting.delete(frame)).toBe(true);
    flushSync(() => frame.dispatchEvent(new Event("load")));
  };
}

/** Keeps what every frame says from the window until the answer is called, then hands it on in order. */
function lateWords(): () => void {
  const waiting: MessageEvent[] = [];
  const frames = () => [...document.querySelectorAll("iframe")].map((each) => each.contentWindow);
  const hold = (event: MessageEvent) => {
    if (!frames().some((each) => each === event.source)) return;
    event.stopImmediatePropagation();
    waiting.push(event);
  };
  window.addEventListener("message", hold, true);
  return () => {
    window.removeEventListener("message", hold, true);
    for (const { data, origin, source, ports } of waiting)
      window.dispatchEvent(
        new MessageEvent("message", { data, origin, source, ports: [...ports] }),
      );
  };
}

const focusCard = () =>
  inShown("[data-card-body]").closest<HTMLElement>('[data-stage-entry="shown"]')?.focus();

const painted = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** The character the cursor rests on and the mode its strip names, or null for each that is not shown. */
const shown = async (title: string) => ({
  cursor: (await cursorDrawn(title)) ? await cursorChar(title) : null,
  strip: strip()?.getAttribute("data-visual-keys") ?? null,
});

test("a key pressed while a card's body loads leaves the cursor and its strip both shown", async () => {
  const arrive = lateLoads();
  const speak = lateWords();
  const { bridge } = await openVimWindow([FIRST, NEXT]);
  // A change of theme is kept, where a refused save would draw the bodies back in the old one.
  bridge.answer("inf:settings:appearance:set", (appearance) => appearance);
  await expect.poll(() => cardBodyFrame(FIRST)).not.toBeNull();
  const frame = cardBodyFrame(FIRST) as HTMLIFrameElement;

  // Pressed before the body is ready, the key waits for its words.
  focusCard();
  await userEvent.keyboard("w");
  expect(frame.hasAttribute("data-frame-drawn")).toBe(false);
  speak();
  await expect.poll(() => shown(FIRST)).toEqual({ cursor: "n", strip: "cursor" });

  // The `load` of the very document the cursor is in, which waits for every picture, changes nothing.
  await arrive(frame);
  await painted();
  expect(await shown(FIRST)).toEqual({ cursor: "n", strip: "cursor" });
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => shown(FIRST)).toEqual({ cursor: null, strip: null });

  // Pressed as the body is drawn again, the key waits for the new document.
  await stageAtRest();
  // The card behind draws its first document now, so this change of theme comes before its `load` is in.
  await expect
    .poll(() => document.querySelector(`iframe[title="${NEXT} body"][data-frame-drawn]`))
    .not.toBeNull();
  flushSync(() => useShellStore.getState().setTheme("light"));
  expect(frame.hasAttribute("data-frame-drawn")).toBe(false);
  command(bridge, "cards.cursor");
  await bodyDrawn(FIRST);
  await expect.poll(() => shown(FIRST)).toEqual({ cursor: "T", strip: "cursor" });
  // Drawn again with the cursor in it, a body ends the mode (docs/keyboard.md, "Selecting words by keys").
  flushSync(() => useShellStore.getState().setTheme("dark"));
  await bodyDrawn(FIRST);
  await expect.poll(() => shown(FIRST)).toEqual({ cursor: null, strip: null });
  flushSync(() => useShellStore.getState().setTheme("light"));

  // Pressed on a first document the body has already moved on from, the key waits for the one that stays.
  command(bridge, "cards.next");
  const next = await bodyDrawn(NEXT);
  await stageAtRest();
  const superseded = next.srcdoc;
  focusCard();
  await userEvent.keyboard("w");
  await expect.poll(strip).not.toBeNull();
  await arrive(next);
  expect(next.srcdoc).not.toBe(superseded);
  await expect.poll(() => shown(NEXT)).toEqual({ cursor: "n", strip: "cursor" });
});
