import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { box, boxLocator, openOverlay, TITLES } from "./overlayMessage";
import { stageAtRest } from "./stack";

/**
 * Intent: the approved plan puts Interrupt in the card overlay's message box
 * too (docs/composer.md, "Interrupting your first mate"). Fixture: the
 * overlay open over a home whose first mate starts a turn. Failure: the
 * overlay never hears of the turn, or its button or ⌃C interrupts nothing.
 */

const interrupt = () =>
  document.querySelector<HTMLElement>("[data-overlay-message] [data-interrupt-firstmate]");

test("the card overlay's message box interrupts the first mate's turn by button and by ⌃C", async () => {
  const bridge = await openOverlay(TITLES, null);
  bridge.answer("inf:firstmate:interrupt", { outcome: "interrupted" });
  await expect.poll(() => box()?.disabled).toBe(false);
  await stageAtRest();
  expect(interrupt()).toBeNull();

  bridge.push("inf:firstmate:turn", { turn: { id: "turn-1", offered: true } });
  await expect.poll(interrupt).not.toBeNull();
  await userEvent.click(interrupt() as HTMLElement);
  await expect
    .poll(() => bridge.requests("inf:firstmate:interrupt"))
    .toEqual([[{ turnId: "turn-1" }]]);

  bridge.push("inf:firstmate:turn", { turn: { id: "turn-2", offered: true } });
  await userEvent.click(boxLocator());
  await userEvent.keyboard("{Control>}c{/Control}");
  await expect
    .poll(() => bridge.requests("inf:firstmate:interrupt").at(-1))
    .toEqual([{ turnId: "turn-2" }]);
});
