import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { conversation, mateBubble, yourBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { promptInput } from "./prompt";
import {
  AFTER_HANG_LINE,
  HANGS_ONCE_WORDS,
  HUNG_TASK_TITLE,
  hangsOnce,
} from "./scenarios/interruptFirstmate";
import { stageAtRest } from "./stack";

/**
 * Interrupting a stuck first mate from the window (docs/composer.md,
 * "Interrupting your first mate"). The captain: "we should give user an
 * explicit control to interrupt first mate's turn so it can unstuck", and
 * the picked answer: the message "waits, marked Interrupted, with Try again
 * beside it". Here the window, the core and the model client meet: the
 * model never answers, and only the press frees the first mate.
 */

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("a turn that hangs is ended from the message box, and Try again has the message answered", async () => {
  launched = await launchApp({ scenarios: [hangsOnce], withMockProvider: true });
  const { page, mockProvider } = launched;
  await expect(promptInput(page)).toBeEnabled({ timeout: 30_000 });
  const interrupt = page.locator("[data-interrupt-firstmate]");
  await expect(interrupt).toHaveCount(0);

  await promptInput(page).fill(HANGS_ONCE_WORDS);
  await promptInput(page).press("Enter");
  await expect.poll(() => mockProvider?.heldThreadAnswers(), { timeout: 30_000 }).toBe(1);

  // Offered at once for a turn on the captain's message, while a draft waits in the box.
  await promptInput(page).fill("and the docs");
  await expect(interrupt).toHaveAccessibleName(m.commandFirstmateInterrupt());
  await interrupt.click();
  // The button goes as the turn ends; the draft keeps the first mate listening, never idle.
  await expect(interrupt).toHaveCount(0, { timeout: 30_000 });
  await expect(yourBubble(page)).toContainText(HANGS_ONCE_WORDS);
  await expect(mateBubble(page)).toHaveText(m.shellLastTurnInterrupted());
  await expect(promptInput(page)).toHaveValue("and the docs");
  await expect(promptInput(page)).toBeFocused();

  // What the hung turn answers now does nothing.
  mockProvider?.releaseThreadAnswer();

  // The conversation's Try again names the same message.
  const tryAgain = page.getByRole("button", { name: m.shellTryAgain(), exact: true });
  const asked = (await tryAgain.getAttribute("data-try-again")) ?? "";
  await mateBubble(page).click();
  await expect(conversation(page).locator("[data-try-again]")).toHaveAttribute(
    "data-try-again",
    asked,
  );
  await stageAtRest(page);
  await page.keyboard.press("Escape");

  await tryAgain.click();
  await expect(mateBubble(page)).toHaveText(AFTER_HANG_LINE, { timeout: 30_000 });
  await expect(interrupt).toHaveCount(0);
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  expect(tasks.map((task) => task.title)).not.toContain(HUNG_TASK_TITLE);
});
