import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { openOverlay, TITLES } from "./overlayMessage";
import { stageAtRest } from "./stack";

/**
 * A refusal stays on its card in the card overlay (docs/card-overlay.md,
 * "How the page draws"), also for the last card, which leaves the stage as it
 * is pressed (primitives/predicted-changes.md): the panel is closed for good
 * when it goes, so it waits for the answer. That a press that is made sends
 * the panel away once is card-overlay-stays.test.tsx's.
 */

const REASON = "The request could not be completed.";

test("the last card's press keeps the overlay up until its answer, and a refusal brings the card back in it", async () => {
  const bridge = await openOverlay(TITLES.slice(0, 1), null);
  let refuse = () => {};
  bridge.answer(
    "inf:cards:act",
    () =>
      new Promise<never>((_resolve, reject) => {
        refuse = () =>
          reject(new Error(`Error invoking remote method 'inf:cards:act': Error: ${REASON}`));
      }),
  );
  const card = page.getByRole("region", { name: TITLES[0], exact: true });
  await expect.element(card).toBeVisible();
  await stageAtRest();

  await userEvent.click(page.getByRole("button", { name: "Approve", exact: true }));
  await expect.poll(() => card.query()).toBeNull();
  await expect.poll(() => document.querySelector('[data-stage-entry="outgoing"]')).toBeNull();
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);

  refuse();
  await expect.element(card).toBeVisible();
  await expect.element(page.getByRole("alert")).toHaveTextContent(REASON);
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);
});
