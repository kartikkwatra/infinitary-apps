import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { box, openOverlay, TITLES } from "./overlayMessage";
import { shownEntry, stageAtRest } from "./stack";

/**
 * While the last card's press waits for its answer the card overlay stays up
 * with its message box alone (docs/card-overlay.md, "Leaving"), and it must
 * not get in the way of the app behind: INF-7335's approved plan, "The panel
 * takes clicks only on rectangles the page reports", and the overlay's rule
 * that it goes once the last card closes with nothing unsent. That a refusal
 * brings the card back is card-overlay-refused-last-card.test.tsx's.
 */

test("while the last press waits, no click or key meant for the app behind is taken, and the overlay goes at the answer", async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "win32");
  const bridge = await openOverlay(TITLES.slice(0, 1), null);
  let take = () => {};
  bridge.answer(
    "inf:cards:act",
    () =>
      new Promise<object>((resolve) => {
        take = () => resolve({});
      }),
  );
  const card = page.getByRole("region", { name: TITLES[0], exact: true });
  await expect.element(card).toBeVisible();
  await stageAtRest();
  const drawn = shownEntry()?.getBoundingClientRect();
  if (!drawn) throw new Error("The overlay shows no card");
  /** Whether a click where the card's upper part stood is the overlay's: the box alone stands lower. */
  const taken = () => {
    const [x, y] = [(drawn.left + drawn.right) / 2, drawn.top + 8];
    return (bridge.requests("inf:overlay:shape").at(-1)?.[0] ?? []).some(
      (b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height,
    );
  };
  await expect.poll(taken).toBe(true);

  await userEvent.click(page.getByRole("button", { name: "Approve", exact: true }));
  await expect.poll(() => document.querySelector('[data-stage-entry="outgoing"]')).toBeNull();
  await expect.poll(taken).toBe(false);
  await expect.poll(() => document.activeElement?.matches("[data-stage]")).toBe(true);
  await userEvent.keyboard("wasd");
  expect(box()?.value).toBe("");
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);

  take();
  bridge.answer("inf:cards:list", []);
  bridge.push("inf:cards", []);
  await expect.poll(() => bridge.requests("inf:overlay:hide").length).toBe(1);
});
