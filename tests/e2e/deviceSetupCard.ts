import { expect, type Page } from "@playwright/test";
import { cardBody } from "./frames";
import { expectNoCard, shownCard } from "./stack";

/**
 * Presses Not now on a joined computer's setup card, titled `title`, once the
 * card has drawn what that computer reported, and returns once it is down.
 *
 * INF-21109: the host revises the card right after the join, when its work
 * connects and again when its sign-ins arrive. Each revision lays the card out
 * again, so a press aimed at an earlier one can land beside the button, on the
 * card's body, where nothing hears it. Only the last of them draws the rows.
 */
export async function turnDownDeviceSetup(
  page: Page,
  title: string,
  options: { timeout?: number } = {},
): Promise<void> {
  const card = shownCard(page, title);
  await expect(cardBody(card, title).locator("[data-setup-row]").first()).toBeVisible(options);
  await card.getByRole("button", { name: "Not now", exact: true }).click();
  await expectNoCard(page, title);
}
