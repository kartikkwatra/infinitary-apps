import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, shownEntry, stageAtRest } from "./stack";
import { APP_WINDOW, openWindow } from "./window";

// INF-24051, from the captain's report "i can't even scroll down the card on
// this screen": in iPhone Safari the prepared next card's frame lay over the
// shown card and took the finger's drag, though inert, transparent and with no
// pointer events (docs/renderer.md, "Prepared successor").

const READING = "The harbour note you are reading";
const NEXT = "The tide table";
const PARAGRAPHS = Array.from(
  { length: 30 },
  (_, index) => `<p>Berth ${index + 1} is free at high tide.</p>`,
).join("");
const PHONE = { width: 393, height: 852 };

const warmEntry = () =>
  document.querySelector<HTMLElement>('[data-card-layer] [data-stage-entry="warm"]');

/**
 * The entry on top at nine points down the words the shown card has in view.
 * Chromium's hit test skips an inert entry, which iOS Safari's scrolling does
 * not, so the prepared one can be hit while it reads.
 */
function onTopOfWords(): string[] {
  const words = shownEntry()?.querySelector("[data-card-body]")?.getBoundingClientRect();
  const warm = warmEntry();
  if (!words || !warm) throw new Error("The stage holds no shown card with a prepared one");
  const { pointerEvents } = warm.style;
  warm.inert = false;
  warm.style.pointerEvents = "auto";
  try {
    return Array.from({ length: 9 }, (_, i) => {
      const y = words.top + (words.height * (i + 1)) / 10;
      const hit = document.elementFromPoint(words.left + words.width / 2, y);
      return hit?.closest("[data-stage-entry]")?.getAttribute("data-stage-entry") ?? "none";
    });
  } finally {
    warm.inert = true;
    warm.style.pointerEvents = pointerEvents;
  }
}

test("the prepared next card lies under the shown one, on a phone's page and in the window", async () => {
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const home = subscribed(
    await seededHome({
      notes: [
        { id: "reading", title: READING, body: PARAGRAPHS },
        { id: "tides", title: NEXT, body: PARAGRAPHS },
      ],
    }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(PHONE.width, PHONE.height);
  await openWindow(bridge);
  for (const size of [PHONE, APP_WINDOW]) {
    await page.viewport(size.width, size.height);
    await bodyDrawn(READING);
    await expect
      .poll(() => warmEntry()?.querySelector("iframe")?.hasAttribute("data-frame-drawn"), {
        message: `the next card is drawn ahead at ${size.width} wide`,
      })
      .toBe(true);
    await stageAtRest();
    expect(onTopOfWords(), `on top of the words at ${size.width} wide`).toEqual(
      Array(9).fill("shown"),
    );
  }
});
