import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { StoodInNotification } from "../../src/main/host/notificationCenterStandIn";
import { STOOD_IN_NOTIFICATIONS } from "../../src/main/host/notificationCenterStandIn";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { windowShot } from "./pictures";
import { nowFrame } from "./rails";
import {
  FOCUS_ARRIVALS,
  FOCUS_CREW,
  FOCUS_CREW_PROMPT_MARKER,
  FOCUS_FIRST,
  FOCUS_NOTE,
  FOCUS_ONE_NOTE,
  FOCUS_SECOND,
  focusArrivals,
  focusCrewDecision,
} from "./scenarios/focusMode";
import { SELF_MERGE_NOTE_PROMPT_MARKER, selfMergeNote } from "./scenarios/selfMergeNote";
import { git, seedMeterlab } from "./selfMergeProject";
import { cardLeave, showCard, shownCard, shownEntry, stageAtRest } from "./stack";
import { focusedRegion, pressWindowKey, regionAfter } from "./windowKeys";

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

/** The decision the person is reading while cards arrive, saved before the app opens. */
function seedReading(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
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
  } finally {
    db.close();
  }
}

/**
 * The captain's ask for a focus mode, the approved plan's focus switch
 * (docs/project-focus.md, "Focus mode"): while a decision is read, notes wait
 * in silence and cards that ask are named beside it.
 */
test("focus mode holds notes, names decisions beside the card and offers the held ones back", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-focus-mode-");
  // A project that merges on its own, whose merged note the crewmate puts up.
  const bare = seedMeterlab(userDataDir);
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf((branch) => git("-C", bare, "rev-parse", `refs/heads/${branch}`));
  seedReading(userDataDir);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [focusArrivals, focusCrewDecision, selfMergeNote],
    env: { ...github.env, INFINITARY_NOTIFICATIONS_STAND_IN: "1" },
  });
  const { page, app, mockProvider } = launched;
  const column = page.locator("[data-focus-column]");
  const count = page.locator("[data-focus-count]");
  const rows = column.locator("[data-focus-row]");
  const chimes = () => page.evaluate(() => document.documentElement.dataset.focusChimes ?? "0");
  // The stand-in's posts (src/main/host/notificationCenterStandIn.ts).
  const posted = () =>
    app.evaluate(
      (_electron, key) =>
        (
          (globalThis as Record<symbol, unknown>)[Symbol.for(key)] as
            | StoodInNotification[]
            | undefined
        )?.map(({ title, body }) => `${title} ${body}`) ?? [],
      STOOD_IN_NOTIFICATIONS.description ?? "",
    );
  try {
    // In the background, where an arriving card raises a computer notification.
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.isFocused = () => false;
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
    await waitForFirstmateIdle(page);
    await askFirstmate(page, `${SPAWN_PROMPT_MARKER} meterlab ${FOCUS_CREW_PROMPT_MARKER}`);
    await expect(rows.filter({ hasText: FOCUS_CREW })).toBeVisible({ timeout: 90_000 });
    await expect.poll(chimes).toBe("3");
    await expect(count).toHaveAttribute("data-focus-count", "2");
    // One notification for each card that asks, and none for either note.
    await expect.poll(async () => (await posted()).length).toBe(3);
    const notices = (await posted()).join("\n");
    for (const title of [FOCUS_FIRST, FOCUS_SECOND, FOCUS_CREW]) expect(notices).toContain(title);
    await stageAtRest(page);
    expect(await boxesApart(column, page.locator("[data-card-layer] [data-card-slot]"))).toBe(true);
    if (evidence) await windowShot(page, join(evidence, "after-column.png"));

    await resizeWindow(app, page, { width: 960, height: 820 });
    await expect(column).toHaveAttribute("data-focus-column", "line");
    await stageAtRest(page);
    expect(await boxesApart(column, shownEntry(page))).toBe(true);
    for (const part of ["[data-topbar-start]", "[data-project-focus], [data-focus-mode-alone]"])
      expect(await boxesApart(column, page.locator(part).first())).toBe(true);
    if (evidence) await windowShot(page, join(evidence, "after-narrow.png"));
    // Folded, the other cards that ask open from the line.
    const more = column.locator("[data-focus-more]");
    await expect(more).toHaveAttribute("data-focus-more", "2");
    await more.click();
    for (const title of [FOCUS_FIRST, FOCUS_SECOND, FOCUS_CREW])
      await expect(column.locator("[data-focus-panel]").getByText(title)).toBeVisible();
    if (evidence) await windowShot(page, join(evidence, "after-narrow-more.png"));
    await page.keyboard.press("Escape");
    await expect(column.locator("[data-focus-panel]")).toHaveCount(0);
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await expect(column).toHaveAttribute("data-focus-column", "column");

    // F6 reaches the column, where Enter opens the held cards.
    let region = await focusedRegion(page);
    for (let press = 0; press < 8 && region !== "column"; press += 1)
      region = await regionAfter(app, page, region, "F6");
    expect(region).toBe("column");
    await expect(count).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows.filter({ hasText: FOCUS_NOTE })).toBeVisible();
    if (evidence) await windowShot(page, join(evidence, "after-held-list.png"));
    await rows.filter({ hasText: FOCUS_NOTE }).click();
    await expect(shownCard(page, FOCUS_NOTE)).toBeVisible();
    await expect(count).toHaveAttribute("data-focus-count", "1");
    await stageAtRest(page);
    await cardLeave(page, shownEntry(page)).click();
    await expect(shownCard(page, READING)).toBeVisible();

    for (const title of [READING, FOCUS_FIRST, FOCUS_SECOND, FOCUS_CREW]) {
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
    if (evidence) await windowShot(first.page, join(evidence, "after-empty-stage.png"));
  } finally {
    await first.close();
  }
  seedReading(userDataDir);
  const second = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [focusArrivals],
  });
  const { page, app, mockProvider } = second;
  try {
    const count = page.locator("[data-focus-count]");
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await showCard(page, READING);
    await expect(count).toHaveAttribute("data-focus-count", "0");
    await askFirstmate(page, FOCUS_ONE_NOTE);
    await expect(count).toHaveAttribute("data-focus-count", "1", { timeout: 60_000 });
    await expect(page.locator("[data-card-new]")).toHaveCount(0);
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(page.locator("[data-card-new]")).toBeVisible();
    const offer = page.locator('[data-focus-offer="off"]');
    await expect(offer).toContainText(FOCUS_NOTE);
    await expect(shownCard(page, READING)).toBeVisible();
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "after-off.png"));
    await offer.getByRole("button", { name: m.focusModeClose() }).click();
    await expect(page.locator("[data-focus-column]")).toHaveCount(0);
  } finally {
    await second.close();
    await mockProvider?.close();
  }
});

/** A task for the Tasks panel to list, so the right side has a panel to close. */
function seedListedTask(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), {
      id: "focus-task",
      title: "Chart the ferry crossing",
      status: "queued",
    });
  } finally {
    db.close();
  }
}

/**
 * The approved plan's "Fold side panels" piece and the captain's ask for an
 * option to see the panels in focus mode (docs/project-focus.md, "Focus
 * mode"): while focus is on neither side panel column is drawn until the
 * person asks for them with the button beside the moon or its key, and each
 * comes back with every panel as the person left it.
 */
test("focus mode closes both side panels and brings them back as they were", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-focus-panels-");
  seedReading(userDataDir);
  seedListedTask(userDataDir);
  let launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [focusArrivals],
  });
  const { mockProvider } = launched;
  let { page, app } = launched;
  const panels = () => page.locator("[data-side-panel]:visible");
  const panelsSwitch = () => page.locator("[data-focus-panels-switch]");
  const stageWidth = async () => (await page.locator("[data-stage]").boundingBox())?.width;
  // Each panel's own collapsed and hidden state, as the rail draws it.
  const drawn = () =>
    page.locator("[data-side-panel]").evaluateAll((all) =>
      all.map((panel) => ({
        id: panel.getAttribute("data-side-panel"),
        side: panel.parentElement?.getAttribute("data-rail"),
        collapsed: panel.hasAttribute("data-side-panel-collapsed"),
        hidden: panel.hasAttribute("hidden"),
      })),
    );
  try {
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await showCard(page, READING);
    await askFirstmate(page, FOCUS_ONE_NOTE);
    await waitForFirstmateIdle(page);
    const activity = page.locator('[data-rail="left"] [data-side-panel="activity"]');
    const tasks = page.locator('[data-rail="right"] [data-side-panel="now"]');
    await expect(activity).toBeVisible();
    await expect(tasks).toBeVisible();
    // Both start collapsed: one is opened, so the two states differ and must both come back.
    await activity.locator("header [data-side-panel-chevron]").click();
    await expect(activity).not.toHaveAttribute("data-side-panel-collapsed");
    await expect(tasks).toHaveAttribute("data-side-panel-collapsed");
    await stageAtRest(page);
    const before = await drawn();
    const between = await stageWidth();
    if (evidence) await windowShot(page, join(evidence, "panels-before.png"));

    await expect(panelsSwitch()).toHaveCount(0);
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(page.locator("[data-focus-count]")).toBeVisible();
    await expect(panels()).toHaveCount(0);
    await expect(panelsSwitch()).toHaveAccessibleName(m.focusModeShowPanels());
    await expect.poll(stageWidth).toBe(await page.evaluate(() => window.innerWidth));
    await expect(shownCard(page, READING)).toBeVisible();
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "panels-closed.png"));

    // Out of reach of F6 as well as of the eye.
    let region = await focusedRegion(page);
    for (let press = 0; press < 6; press += 1) {
      region = await regionAfter(app, page, region, "F6");
      expect(region ?? "").not.toMatch(/^panel:/);
    }

    // A narrow window, where the input would share a column with a panel's header.
    await resizeWindow(app, page, { width: 960, height: 700 });
    await stageAtRest(page);
    await expect(page.locator("html[data-prompt-on-panels]")).toHaveCount(0);
    await expect(page.locator("[data-rail-lifted], [data-rail-headers-only]")).toHaveCount(0);
    if (evidence) await windowShot(page, join(evidence, "panels-closed-narrow.png"));
    await resizeWindow(app, page, { width: 1600, height: 900 });

    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(tasks).toBeVisible();
    await expect.poll(drawn).toEqual(before);
    await expect.poll(stageWidth).toBe(between);

    // A panel's own command still reaches its panel while focus is on.
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(panels()).toHaveCount(0);
    await pressWindowKey(app, "f", ["meta", "shift"]);
    await expect(tasks).toBeVisible();
    await expect(nowFrame(page).locator("input:focus")).toBeVisible();
    await expect(page.locator("[data-focus-count]")).toBeVisible();
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "panels-asked.png"));

    // Turned off and on, they close again.
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(page.locator("[data-focus-count]")).toHaveCount(0);
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(panels()).toHaveCount(0);

    // Shown on a press: every panel as it was left, Tasks open since Find a task
    // opened it, and within F6's reach.
    await panelsSwitch().click();
    await expect
      .poll(drawn)
      .toEqual(
        before.map((panel) => (panel.id === "now" ? { ...panel, collapsed: false } : panel)),
      );
    await expect(tasks).toBeVisible();
    await expect(panelsSwitch()).toHaveAccessibleName(m.focusModeHidePanels());
    await expect(panelsSwitch()).toHaveAttribute("aria-pressed", "true");
    await expect(shownCard(page, READING)).toBeVisible();
    await stageAtRest(page);
    if (evidence) await windowShot(page, join(evidence, "panels-shown.png"));
    region = await focusedRegion(page);
    for (let press = 0; press < 8 && !region?.startsWith("panel:"); press += 1)
      region = await regionAfter(app, page, region, "F6");
    expect(region).toMatch(/^panel:/);

    // The key hides and shows them as the button does.
    await pressWindowKey(app, "b", ["meta", "shift"]);
    await expect(panels()).toHaveCount(0);
    await expect(panelsSwitch()).toHaveAttribute("aria-pressed", "false");
    await pressWindowKey(app, "b", ["meta", "shift"]);
    await expect(tasks).toBeVisible();

    // The choice holds through focus off and on, and through a restart.
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(panelsSwitch()).toHaveCount(0);
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(page.locator("[data-focus-count]")).toBeVisible();
    await expect(tasks).toBeVisible();
    await launched.close();
    launched = await launchApp({ userDataDir });
    ({ page, app } = launched);
    await resizeWindow(app, page, { width: 1600, height: 900 });
    await expect(page.locator("[data-focus-count]")).toBeVisible();
    await expect(page.locator('[data-rail="right"] [data-side-panel="now"]')).toBeVisible();
    await expect(panelsSwitch()).toHaveAttribute("aria-pressed", "true");

    // A panel's own command brings them back without saving the choice, and
    // the button then hides them.
    await panelsSwitch().click();
    await expect(panels()).toHaveCount(0);
    await pressWindowKey(app, "f", ["meta", "shift"]);
    await expect(nowFrame(page).locator("input:focus")).toBeVisible();
    await expect(panelsSwitch()).toHaveAccessibleName(m.focusModeHidePanels());
    await panelsSwitch().click();
    await expect(panels()).toHaveCount(0);
    await pressWindowKey(app, "f", ["meta", "shift"]);
    await expect(panelsSwitch()).toHaveAttribute("aria-pressed", "true");
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(panelsSwitch()).toHaveCount(0);
    await pressWindowKey(app, "d", ["meta", "shift"]);
    await expect(panels()).toHaveCount(0);
  } finally {
    await launched.close();
    await mockProvider?.close();
  }
});
