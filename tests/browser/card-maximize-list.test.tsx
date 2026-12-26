import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { MAXIMIZE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, showCard, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The captain's ask: "Is it possible that if I maximize the task
 * card, the left list is still visible?", with a row's pick keeping the
 * maximized view, Esc restoring it and the keyboard reaching the list. Their
 * window is 2,552 px at Size 110%, 2,320 px of the app's own.
 */

const TITLES: [string, string, string] = [
  "Compare the two launch plans",
  "Pick the release window",
  "Name the export button",
];
const WINDOW = 2_320;

const one = (selector: string) => document.querySelector<HTMLElement>(selector);
const box = (selector: string) => (one(selector) as HTMLElement).getBoundingClientRect();
const maximized = () => one("[data-card-layer][data-card-maximized]") !== null;
const list = () => one('[data-view-column="list"]');
const rows = () => [...(list()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
const focusedColumn = () =>
  document.activeElement?.closest("[data-view-column]")?.getAttribute("data-view-column") ?? null;
const shownCard = (title: string) => page.getByRole("region", { name: title, exact: true });

async function maximize(): Promise<void> {
  const button = page.getByRole("button", { name: MAXIMIZE_LABEL, exact: true });
  (button.query() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(maximized).toBe(true);
  await stageAtRest();
}

test("a maximized card keeps the list at the far left, picked and walked from the keyboard", async () => {
  const home = subscribed(await seededHome({ titles: TITLES }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(WINDOW, 936);
  await openWindow(bridge);
  await showCard(TITLES[0]);

  await maximize();
  await expect.poll(list).not.toBeNull();
  const rail = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--rail-docked-right"),
  );
  expect(box('[data-view-column="list"]').left).toBe(16);
  expect(box('[data-view-column="list"]').width).toBe(440);
  expect(box("[data-card-layer]").left).toBe(16 + 440 + 16);
  expect(box("[data-card-layer]").right).toBe(WINDOW - Math.max(16, rail));
  expect(box('[data-view-column="list"]').top).toBe(box("[data-card-layer]").top);

  // A row's press keeps the maximized view.
  await userEvent.click(rows()[1] as HTMLElement);
  await expect.element(shownCard(TITLES[1])).toBeVisible();
  await expect.poll(maximized).toBe(true);

  // So does an arrow in the list, and Enter puts the keyboard in the card.
  list()?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(shownCard(TITLES[2])).toBeVisible();
  await stageAtRest();
  expect(maximized()).toBe(true);
  await userEvent.keyboard("{Enter}");
  await expect.poll(focusedColumn).toBe("stack");
  expect(maximized()).toBe(true);

  // The switch's list and stack segments move between them without restoring.
  await userEvent.click(one('[data-card-view="list"]') as HTMLElement);
  await expect.poll(focusedColumn).toBe("list");
  expect(maximized()).toBe(true);

  // Tab goes round the list and the card: back from the list's start to the
  // card's end, and forward from there into the list again.
  const start = list()?.querySelector("button, [tabindex='0']") as HTMLElement;
  start.focus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.poll(focusedColumn).toBe("stack");
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => document.activeElement === start).toBe(true);
  expect(maximized()).toBe(true);

  // Esc restores, from the list too.
  await userEvent.keyboard("{Escape}");
  await expect.poll(maximized).toBe(false);

  // A card opened any other way keeps the usual size.
  await maximize();
  await userEvent.click(page.getByRole("button", { name: "Next card", exact: true }));
  await expect.poll(maximized).toBe(false);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
