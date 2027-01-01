import type { RiskAssessment } from "@shared/risk";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { intersects } from "./layout";
import { bodyDrawn, inCardBody, inShown, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A merge card read again as a past card (design skill, "Past card" and "The
 * risk chart"): its title and risk chart open its one scroller, as a live
 * card's do, so reading on takes both away, the chart never stands over the
 * words, and the title's name takes the ending's place in the PAST strip
 * until it is pressed (INF-23114, the captain's "squeeze the top and bottom
 * white space" plan: the title scrolls away while reading).
 */

const ID = "past-merge-card";
const TITLE = "Long cards take the height a laptop's window has to spare";
const WORDS = [
  "A long card on a laptop showed a few lines of its words between two empty bands.",
  "The bands above and under the card give their room to it, so more of it reads at once.",
  "The buttons, the reply box and the message box keep their places while the card is read.",
  "A window taller than a laptop's keeps the air it had, and a short card keeps its height.",
  "The title and the risk chart leave with the words, and the title's name stands in the strip.",
  "Pressing the name in the strip brings the start of the card back, with its title and chart.",
  "A merge card's facts take one line where the card is cut off, and all of them where it fits.",
  "Key hints stand above the message box where the window has no room for them under it.",
];
const rating = { level: "low", why: "One view, and tests read it" } as const;
const RISK: RiskAssessment = {
  declared: {
    blast: { level: "medium", why: "Every card on the stage" },
    behavior: { level: "medium", why: "Cards stand taller in a short window" },
    undo: rating,
    evidence: rating,
    sensitivity: rating,
    novelty: rating,
    deps: rating,
  },
};

const scroller = () => inShown("[data-card-body]");
const chart = () => inShown("[data-risk-chart]").getBoundingClientRect();
const backToTitle = () =>
  document.querySelector<HTMLButtonElement>(`${SHOWN_ENTRY} [data-card-back-to-title]`);

/** The height the card's words take at the width they wrap at. */
const wordsHeight = () => inCardBody(TITLE, () => document.documentElement.scrollHeight);

test("a past merge card's title and risk chart scroll away with its words, and the strip brings them back", async () => {
  const home = subscribed(await seededHome({ id: ID, title: TITLE, risk: RISK, words: WORDS }));
  await page.viewport(1200, 700);
  await openWindow(fakeBridge(home));
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openPastCard(ID);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
  const frame = await bodyDrawn(TITLE);
  await stageAtRest();

  const view = scroller().getBoundingClientRect();
  expect(intersects(chart(), view), "the chart stands in the scroller as it opens").toBe(true);
  expect(inShown("[data-past-ending]").textContent).toContain("Closed without choosing");
  expect(backToTitle()).toBeNull();
  const opened = chart().top - frame.getBoundingClientRect().top;
  const height = await wordsHeight();

  scroller().scrollTop = 40;
  expect(chart().top - frame.getBoundingClientRect().top, "the chart keeps to its words").toBe(
    opened,
  );

  scroller().scrollTop = 300;
  await expect.poll(() => backToTitle()?.textContent).toBe(TITLE);
  expect(chart().bottom, "the chart is gone from over the words").toBeLessThanOrEqual(view.top);
  // A narrower window measures the chart's box over the body afresh, here while it is scrolled.
  await page.viewport(1190, 700);
  await stageAtRest();
  await page.viewport(1200, 700);
  await stageAtRest();
  expect(await wordsHeight(), "the words wrap as they did when the card opened").toBe(height);

  backToTitle()?.click();
  await expect.poll(() => scroller().scrollTop).toBe(0);
  await expect.poll(backToTitle).toBeNull();
  expect(inShown("[data-past-ending]").textContent).toContain("Closed without choosing");
});
