import type { Card, CardThread } from "@shared/cards";
import type { Appearance, ShellPreferences } from "@shared/preferences";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { HOLD_LIMIT_MS } from "../../src/renderer/src/app/stage/CardLayer";
import { MAXIMIZE_LABEL, RESTORE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { intersects, type Rect, windowBox, within } from "./layout";
import { answerStack, bodyDrawn, inShown, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The captain's report on INF-23943: a card whose body has not arrived by the
 * time the stage stops waiting for it (`HOLD_LIMIT_MS`), once maximized by a
 * press or by the saved opening size (INF-23944), kept the height of the card before it, so the stage centred that short shell and
 * the card's surface hung past the window's foot, under the stack's arrows.
 */
const FIRST = "Pick the release window";
const SLOW = "Keep the old branch name until the checks know the new one";
const berths = (n: number) =>
  Array.from({ length: n }, (_, i) => `<p>Berth ${i + 1} is free at high tide.</p>`).join("");
const boxOf = (element: Element): Rect => element.getBoundingClientRect().toJSON();

/** Pages to the slow card and waits until the stage shows it with no body. */
async function pageToBlankCard(): Promise<void> {
  await userEvent.click(page.getByRole("button", { name: "Next card", exact: true }));
  await expect
    .poll(() => document.querySelector("[data-card-revealed]") !== null, {
      timeout: HOLD_LIMIT_MS + 6_000,
    })
    .toBe(true);
  await expect.element(page.getByRole("region", { name: SLOW, exact: true })).toBeVisible();
}

const sizeButton = (name: string) => page.getByRole("button", { name, exact: true });

async function pressSize(name: string): Promise<void> {
  (sizeButton(name).query() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

async function expectBlankCardInPlace(how: string): Promise<void> {
  await expect.element(sizeButton(RESTORE_LABEL)).toBeVisible();
  await stageAtRest();
  expect(inShown("[data-card-body]").querySelector("iframe")).toBeNull();
  const surface = boxOf(inShown("[data-card-surface]"));
  const pager = boxOf(document.querySelector("[data-card-pager]") as Element);
  expect.soft(within(surface, windowBox()), how).toEqual([]);
  expect.soft(intersects(pager, surface), how).toBe(false);
}

test("a maximized card whose body has not arrived stays inside the window, clear of the stack's arrows", async () => {
  const seeded = subscribed(
    await seededHome({
      notes: [
        { id: "first", title: FIRST, body: berths(6) },
        { id: "slow", title: SLOW, body: berths(60) },
      ],
    }),
  );
  // The slow card's thread has begun: a card listed with none draws its body before the read.
  const home = {
    ...seeded,
    "inf:cards:list": (seeded["inf:cards:list"] as Card[]).map((card) =>
      card.id === "slow" ? { ...card, hasThread: true } : card,
    ),
  };
  const line = { id: 1, cardId: "slow", who: "firstmate", text: "Two checks use it.", at: 2_000 };
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const thread = seeded["inf:cards:thread"] as (id: string) => CardThread;
  bridge.answer("inf:cards:thread", (async (id: string) => {
    if (id !== "slow") return thread(id);
    await arrived;
    return { cardId: id, messages: [line] };
  }) as never);
  const read = home["inf:settings:appearance:get"] as Appearance;
  const appearance: Appearance = { ...read, defaultCardSize: "maximized" };
  bridge.answer("inf:settings:appearance:get", () => appearance);
  const prefs = home["inf:shell:preferences"] as ShellPreferences;
  bridge.answer("inf:shell:preferences", () => ({ ...prefs, appearance }));
  // The reported window: 1,482 by 921 at Size 110%, in the page's pixels.
  await page.viewport(1_347, 837);
  await openWindow(bridge);
  await bodyDrawn(FIRST);
  await stageAtRest();

  // Section: the next card opens maximized after one restored by hand.
  await pressSize(RESTORE_LABEL);
  await expect.element(sizeButton(MAXIMIZE_LABEL)).toBeVisible();
  await stageAtRest();
  await pageToBlankCard();
  await expectBlankCardInPlace("opened maximized");

  // Section: the same blank card, restored and maximized by a press.
  await pressSize(RESTORE_LABEL);
  await expect.element(sizeButton(MAXIMIZE_LABEL)).toBeVisible();
  await stageAtRest();
  await pressSize(MAXIMIZE_LABEL);
  await expectBlankCardInPlace("maximized by a press");
  arrive();
});
