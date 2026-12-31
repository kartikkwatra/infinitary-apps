import { expect, type Locator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { heroShot, windowShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  BUILD,
  BUTTON_LINES_ANSWER,
  BUTTON_LINES_MARKER,
  BUTTON_LINES_REPLY,
  BUTTON_LINES_TITLE,
  buttonLines,
  FIRST_LINES,
  KEEP,
  LATER,
  LATER_ANSWER,
  LATER_REPLY,
  PROMISED,
  REVISED_LINES,
  SETTINGS,
} from "./scenarios/buttonLines";
import { cardReply, shownCard, shownEntry } from "./stack";
import { focusOn } from "./windowKeys";

/**
 * The captain, on INF-22223's plan: "we can have a tooltip per button that has
 * what the "a line per button" has, right?" Each button of a card says what
 * its press starts, what stays and what waits, when the pointer or the
 * keyboard rests on it, and to a screen reader; the card's body never does.
 * The app words the buttons it carries out itself, and a line left out is
 * refused by the button's name. A card saved before the lines existed still
 * shows and answers.
 *
 * Real: the app, the emit, the refusal, the card, its footer, labels and the
 * saved record. Stand-in: the model (the mock provider), so the lines are
 * scripted; how a real model words them is scored apart from this journey.
 *
 * Pictures land in SHOT_DIR when it is set, and the release note's hero pair
 * in HERO_DIR.
 */

const SHOTS = process.env.SHOT_DIR;
const HERO = process.env.HERO_DIR;
/** Where the settings button opens, which its label already named before the lines. */
const PLACE = "Settings › Integrations › Infinitary command";
const DECLINE_LINE = m.cardFollowsDecline();
const CRITIQUE_LINE = m.cardFollowsCritique();
const CAREFUL_LINE = m.planPartCarefulFollows();

const OLDER = {
  taskId: "older-card",
  title: "Which list gets the export button first",
  orders: "Orders first",
  customers: "Customers first",
};

const restLabel = (page: Page) => page.locator("[data-icon-label]");
const button = (page: Page, name: string): Locator =>
  shownEntry(page).getByRole("button", { name, exact: true });

/** The button's label says `line`, from the pointer and then from the keyboard, and a screen reader hears it. */
async function expectLine(page: Page, name: string, line: string): Promise<void> {
  const label = restLabel(page);
  const target = button(page, name);
  await target.hover();
  await expect(label).toBeVisible();
  await expect(label).toContainText(line);
  await cardReply(page).field.hover();
  await expect(label).toBeHidden();
  await focusOn(target, { focusVisible: true });
  await expect(label).toBeVisible();
  await expect(label).toContainText(line);
  await expect(target).toHaveAccessibleDescription(line);
  await focusOn(cardReply(page).field);
  await expect(label).toBeHidden();
}

test("each button of a card says what follows its press, on the pointer, the keyboard and to a screen reader, and a missing line is refused by name", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-button-lines-");
  const repo = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-shop",
    path: repo.repoDir,
    name: "shop",
    setupKind: "clone",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    rigor: "standard",
  });
  db.close();
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [buttonLines],
    userDataDir,
  });
  try {
    const { app, page, mockProvider } = launched;
    await resizeWindow(app, page, { width: 1200, height: 900 });
    const input = promptInput(page);
    await input.click();
    await input.fill(`${BUTTON_LINES_MARKER} one button for both lists`);
    await input.press("Enter");
    await expect(shownCard(page, BUTTON_LINES_TITLE)).toBeVisible({ timeout: 60_000 });

    await test.step("the card with a button left silent was refused, naming only that button", async () => {
      const refusals = (mockProvider?.requestBodies() ?? []).filter((body) =>
        body.includes("Card refused: button"),
      );
      expect(refusals.length).toBeGreaterThan(0);
      expect(refusals[0]).toContain(`${KEEP.label}\\\\\\" (${KEEP.id}) has no follows`);
      expect(refusals[0]).not.toContain(`(${BUILD.id}) has no follows`);
    });

    await test.step("every button says its own line, the app's own words on its own buttons", async () => {
      await expectLine(page, BUILD.label, FIRST_LINES.build);
      await expectLine(page, KEEP.label, FIRST_LINES.keep);
      await expectLine(page, m.cardPlanCritique(), CRITIQUE_LINE);
      await expectLine(page, m.cardDecline(), DECLINE_LINE);
    });

    await test.step("a button keeps its key on its face while its line shows", async () => {
      await button(page, BUILD.label).hover();
      await expect(restLabel(page)).toBeVisible();
      await expect(button(page, BUILD.label)).toContainText(/1$/);
      if (SHOTS) await windowShot(page, `${SHOTS}/after-button-default.png`);
      if (HERO)
        await heroShot(app, page, {
          region: button(page, BUILD.label),
          anchors: [restLabel(page), button(page, m.cardDecline())],
          name: "buttons-say-what-follows",
          dir: HERO,
          ready: async () => {
            await cardReply(page).field.hover();
            await button(page, BUILD.label).hover();
            await expect(restLabel(page)).toBeVisible();
          },
        });
      await button(page, KEEP.label).hover();
      await expect(restLabel(page)).toContainText(FIRST_LINES.keep);
      // The label glides over from the last button, so the picture waits until it rests.
      await atRest(restLabel(page));
      if (SHOTS) await windowShot(page, `${SHOTS}/after-button-keep.png`);
      await cardReply(page).field.hover();
      await expect(restLabel(page)).toBeHidden();
      if (SHOTS) await windowShot(page, `${SHOTS}/after-card-at-rest.png`);
    });

    const body = cardBody(page, BUTTON_LINES_TITLE);
    await test.step("the card's body holds none of the buttons' lines", async () => {
      for (const line of [...Object.values(FIRST_LINES), CRITIQUE_LINE, DECLINE_LINE])
        await expect(body.getByText(line)).toHaveCount(0);
    });

    await test.step("the careful review tick says what it changes once the keyboard is on it", async () => {
      const tick = body.locator('input[name="careful"]').first();
      const line = body.getByText(CAREFUL_LINE).first();
      await expect(line).toBeHidden();
      await expect(tick).toHaveAccessibleDescription(CAREFUL_LINE);
      await focusOn(tick, { focusVisible: true });
      await expect(line).toBeVisible();
      if (SHOTS) await windowShot(page, `${SHOTS}/after-careful-tick.png`);
      await focusOn(cardReply(page).field);
      await expect(line).toBeHidden();
    });

    await test.step("a revision's lines replace the first ones, each on its own button", async () => {
      await cardReply(page).field.fill(BUTTON_LINES_REPLY);
      await cardReply(page).send.click();
      await expect(shownEntry(page).getByText(BUTTON_LINES_ANSWER)).toBeVisible({
        timeout: 60_000,
      });
      await expectLine(page, BUILD.label, REVISED_LINES.build);
      await expectLine(page, KEEP.label, REVISED_LINES.keep);
      // The app carries this press out, so its own words stand in for the author's promise.
      await expectLine(page, SETTINGS.label, PLACE);
      await expect(page.getByText(PROMISED.settings)).toHaveCount(0);
    });

    await test.step("a button that puts the card off says the app's line, not its author's promise", async () => {
      await cardReply(page).field.fill(LATER_REPLY);
      await cardReply(page).send.click();
      await expect(shownEntry(page).getByText(LATER_ANSWER)).toBeVisible({ timeout: 60_000 });
      await expectLine(page, LATER.label, m.cardFollowsUntilWord());
      await expect(page.getByText(PROMISED.later)).toHaveCount(0);
    });
  } finally {
    await launched.close();
  }
});

test("a card saved before its buttons had lines still shows, says none, and takes its answer", async () => {
  const userDataDir = scratchDir("infinitary-button-lines-older-");
  const db = openDatabase(userDataDir);
  seedTask(new TaskService({ db, strict: true }), {
    id: OLDER.taskId,
    title: "Add the export button",
    status: "running",
  });
  new CardStore(db).upsert({
    id: "card-older",
    taskId: OLDER.taskId,
    author: "crewmate",
    priority: 30,
    title: OLDER.title,
    meta: "crewmate 1",
    body: "<p>Orders is the list people export most.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [
      { id: "orders", label: OLDER.orders, default: true },
      { id: "customers", label: OLDER.customers },
    ],
  });
  db.close();
  const launched = await launchApp({ withMockProvider: true, userDataDir });
  try {
    const { page } = launched;
    await expect(shownCard(page, OLDER.title)).toBeVisible();
    await expect(button(page, OLDER.orders)).toHaveAccessibleDescription("");
    await expect(button(page, OLDER.customers)).toHaveAccessibleDescription("");
    // The app still words its own way to say no.
    await expect(button(page, m.cardDecline())).toHaveAccessibleDescription(DECLINE_LINE);
    await button(page, OLDER.customers).click();
    await expect(shownCard(page, OLDER.title)).toHaveCount(0);
    await expect
      .poll(async () =>
        (await page.evaluate((id) => window.infinitary.tasks.detail(id), OLDER.taskId)).events.some(
          (event) => event.kind === "card_resolved" && event.data?.action === "customers",
        ),
      )
      .toBe(true);
  } finally {
    await launched.close();
  }
});
