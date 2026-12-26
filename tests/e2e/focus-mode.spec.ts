import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { windowShot } from "./pictures";
import {
  FOCUS_ARRIVALS,
  FOCUS_FIRST,
  FOCUS_NOTE,
  FOCUS_SECOND,
  focusArrivals,
} from "./scenarios/focusMode";
import { SELF_MERGE_NOTE_PROMPT_MARKER, selfMergeNote } from "./scenarios/selfMergeNote";
import { git, seedMeterlab } from "./selfMergeProject";
import { cardLeave, showCard, shownCard, shownEntry, stageAtRest } from "./stack";
import { pressWindowKey } from "./windowKeys";

const READING = "Choose the launch window";
const evidence = process.env.FOCUS_EVIDENCE;

async function boxesApart(a: Locator, b: Locator): Promise<boolean> {
  const [first, second] = [await a.boundingBox(), await b.boundingBox()];
  if (!first || !second) throw new Error("Nothing drawn to compare");
  return (
    first.x + first.width <= second.x ||
    second.x + second.width <= first.x ||
    first.y + first.height <= second.y ||
    second.y + second.height <= first.y
  );
}

/**
 * The captain's ask for a focus mode, the approved plan's focus switch
 * (docs/project-focus.md, "Focus mode"): while a decision is read, notes wait
 * in silence and cards that ask are named beside it.
 */
test("focus mode holds notes, names decisions beside the card and offers the held ones back", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-focus-mode-");
  const seed = (card: Parameters<CardStore["upsert"]>[0]) => {
    const db = openDatabase(userDataDir);
    try {
      new CardStore(db).upsert(card);
    } finally {
      db.close();
    }
  };
  // A project that merges on its own, whose merged note the crewmate puts up.
  const bare = seedMeterlab(userDataDir);
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf((branch) => git("-C", bare, "rev-parse", `refs/heads/${branch}`));
  seed({
    id: "focus-reading",
    author: "firstmate",
    meta: "firstmate",
    title: READING,
    body: "<p>Keep the launch and its review together.</p>",
    priority: 20,
    status: "ready",
    createdAt: Date.now(),
    actions: [{ id: "go", label: "Use this window", default: true }],
  });
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [focusArrivals, selfMergeNote],
    env: github.env,
  });
  const { page, app, mockProvider } = launched;
  const column = page.locator("[data-focus-column]");
  const count = page.locator("[data-focus-count]");
  const rows = column.locator("[data-focus-row]");
  const chimes = () => page.evaluate(() => document.documentElement.dataset.focusChimes ?? "0");
  const posted = () =>
    app.evaluate(() => (globalThis as unknown as { posted: string[] }).posted.join("\n"));
  try {
    await app.evaluate(({ Notification }) => {
      const seen: string[] = [];
      (globalThis as unknown as { posted: string[] }).posted = seen;
      Notification.prototype.show = function (this: Electron.Notification) {
        seen.push(`${this.title} ${this.body}`);
      };
    });
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await showCard(page, READING);
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "before-switch.png"));

    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(column).toHaveAttribute("data-focus-column", "column");
    await expect(count).toHaveAttribute("data-focus-count", "0");

    await askFirstmate(page, `${SPAWN_PROMPT_MARKER} meterlab ${SELF_MERGE_NOTE_PROMPT_MARKER}`);
    await expect.poll(() => github.merges().length, { timeout: 90_000 }).toBe(1);
    await expect(count).toHaveAttribute("data-focus-count", "1", { timeout: 30_000 });
    expect(await chimes()).toBe("0");
    await waitForFirstmateIdle(page);
    await askFirstmate(page, FOCUS_ARRIVALS);
    await expect(rows.filter({ hasText: FOCUS_FIRST })).toBeVisible({ timeout: 60_000 });
    await expect(rows.filter({ hasText: FOCUS_SECOND })).toBeVisible({ timeout: 60_000 });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(m.uiCardKindDecision());
    await expect(count).toHaveAttribute("data-focus-count", "2");
    await expect(shownCard(page, READING)).toBeVisible();
    await expect(page.locator("[data-card-pager]")).toHaveCount(0);
    expect(await chimes()).toBe("2");
    expect(await posted()).not.toContain(FOCUS_NOTE);
    await stageAtRest(page);
    expect(await boxesApart(column, page.locator("[data-card-layer] [data-card-slot]"))).toBe(true);
    if (evidence) await windowShot(page, join(evidence, "after-column.png"));

    await resizeWindow(app, page, { width: 960, height: 820 });
    await expect(column).toHaveAttribute("data-focus-column", "line");
    await stageAtRest(page);
    expect(await boxesApart(column, shownEntry(page))).toBe(true);
    if (evidence) await windowShot(page, join(evidence, "after-narrow.png"));
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await expect(column).toHaveAttribute("data-focus-column", "column");

    await count.click();
    await expect(rows.filter({ hasText: FOCUS_NOTE })).toBeVisible();
    if (evidence) await windowShot(page, join(evidence, "after-held-list.png"));
    await rows.filter({ hasText: FOCUS_NOTE }).click();
    await expect(shownCard(page, FOCUS_NOTE)).toBeVisible();
    await expect(count).toHaveAttribute("data-focus-count", "1");
    await stageAtRest(page);
    await cardLeave(page, shownEntry(page)).click();
    await expect(shownCard(page, READING)).toBeVisible();

    for (const title of [READING, FOCUS_FIRST, FOCUS_SECOND]) {
      await stageAtRest(page);
      // A card that asks is reached by its row in the column.
      if (!(await shownCard(page, title).isVisible())) {
        await rows.filter({ hasText: title }).click();
        await expect(shownCard(page, title)).toBeVisible();
        await stageAtRest(page);
      }
      await expect(rows.filter({ hasText: title })).toHaveCount(0);
      await shownEntry(page)
        .getByRole("button", { name: title === READING ? "Use this window" : "Go ahead" })
        .click();
      await expect(shownCard(page, title)).toBeHidden();
    }
    const offer = page.locator('[data-focus-offer="finished"]');
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await expect(offer).toContainText(m.focusModeMergedCount({ count: 1 }));
    await expect(offer.getByRole("button", { name: m.focusModeShowFirst() })).toBeVisible();
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "after-offer.png"));
    await offer.locator("[data-focus-clear-merged]").click();
    await expect(offer).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.infinitary.cards.list()).some(
            (card) => card.actions.length === 0 && card.risk && !card.ended,
          ),
        ),
      )
      .toBe(false);
  } finally {
    await launched.close();
    await mockProvider?.close();
    await github.close();
  }
});

test("focus stays on through a relaunch and turning it off brings held cards back", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-focus-relaunch-");
  const first = await launchApp({ userDataDir });
  try {
    await pressWindowKey(first.app, "d", ["meta", "shift"]);
    await expect(first.page.locator("[data-focus-count]")).toBeVisible();
  } finally {
    await first.close();
  }
  const second = await launchApp({ userDataDir });
  const { page, app } = second;
  try {
    await expect(page.locator("[data-focus-count]")).toBeVisible();
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(page.locator("[data-focus-column]")).toHaveCount(0);
  } finally {
    await second.close();
  }
});
