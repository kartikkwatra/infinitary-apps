import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  type Card,
  type RiskAssessment,
  SETTLE_FACTS_OPEN,
  TURN_IMAGE_MAX_BYTES,
} from "../../src/shared/cards";
import * as m from "../../src/shared/i18n/messages.generated";
import type { UiSize } from "../../src/shared/preferences";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import { seedDelivery } from "../helpers/taskDelivery";
import { bodyIn, cardBody, drawnFrameIn } from "./frames";
import { type LaunchedApp, type LaunchOptions, launchApp } from "./launch";
import { intersects, type Rect, resizeWindow, settled, within } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, windowShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { pastePictures, promptInput } from "./prompt";
import {
  CARD_FILES_PACK_PROMPT_MARKER,
  CARD_FILES_PACK_TITLE,
  cardFilesPack,
} from "./scenarios/cardFiles";
import {
  LONG_CARD_ADDED,
  LONG_CARD_LATE,
  LONG_CARD_MARKER,
  LONG_CARD_REPLY,
  LONG_CARD_TITLE,
  laptopCards,
  SHORT_CARD_MARKER,
  SHORT_CARD_TEXT,
  SHORT_CARD_TITLE,
} from "./scenarios/laptopCards";
import {
  cardLeave,
  cardReply,
  cardScroller,
  cardSurface,
  completionAction,
  crewCardReady,
  factsStrip,
  riskChart,
  showCard,
  shownCard,
  shownEntry,
  stageAtRest,
} from "./stack";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * The captain's ask for a laptop's window: "there's still a ton of whitespace
 * while the card is so short and don't render much real content. design how we
 * can better squeeze the top and bottom white space in such case so we can
 * free up more real estate for the card body", and the plan approved from it
 * (docs/renderer.md, "Short windows"; docs/keyboard.md, "Where a hint
 * stands"). The heights are that plan's own checks for the captain's window,
 * 1482 × 915 at Size 110%. Real app, hermetic home, a local project and a
 * scripted crewmate.
 */
const CAPTAINS_WINDOW = { width: 1482, height: 915 };
const CAPTAINS_SIZE = 110;
/** The plan's own floors for its text in sight, in window px. */
const TEXT_AS_IT_OPENS = 375;
const TEXT_READING_ON = 480;
/** What the same views showed of their text before that plan, measured once on the app as it was, in window px. */
const TEXT_BEFORE = { rails: 228, thread: 308, past: 376 };

const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
const picture = async (page: Page, name: string) => {
  if (evidence) await windowShot(page, join(evidence, `${name}-after.png`));
};

const TASK = "task-meter-readings";
/** The task it came from, which the card names under its title. */
const ROUND = "task-meter-round";
/** Too long for one line beside the checks, as the branch in the captain's picture is. */
const BRANCH = "fix/3488-saved-meter-readings-load-back-whole-after-a-restart-part-way-30bc";

const HEAD = "3488".repeat(10);
const BASE = "a41c".repeat(10);

const RISK: RiskAssessment = {
  declared: {
    blast: { level: "low", why: "The readings page alone" },
    behavior: { level: "medium", why: "Older readings show again" },
    undo: { level: "low", why: "A revert restores the old page" },
    evidence: { level: "low", why: "The readings tests pass" },
    sensitivity: { level: "low", why: "No sign-in or saved data" },
    novelty: { level: "medium", why: "A new reader for old files" },
    deps: { level: "low", why: "Nothing added" },
  },
};

/** The choice taken on the short card, which leaves its line above the message box. */
const LAMP_CHOICE = "Leave the lamp green";
/** What the person asks under the long card, which opens its thread. */
const THREAD_WORDS = "Is the gauge covered too?";

/** A merge card whose whole story fits the window, facts included. */
const FITTING_TITLE = "fix: the gauge names its meter";
/** The captain's merge card as an answered one: read again from its task. */
const PAST_CARD = "card-meter-past";
const PAST_TITLE = "fix: older meter readings load back whole after the meter restarts part way";

/**
 * The card of the captain's picture, on a finished task: a two-line title, the
 * task it came from, a risk chart, two passed states, a long change's name and
 * its line counts, too much for one line of facts, and a story far longer than
 * the window. A short note stands behind it. `beside` adds a merge card that
 * fits and a long one already answered.
 */
function seedPicturedCards(
  tasks: TaskService,
  cards: CardStore,
  now: number,
  beside: boolean,
): void {
  seedTask(tasks, {
    id: ROUND,
    title: "Outside intake round",
    status: "cancelled",
    repoId: "repo-meterlab",
  });
  const finished = (id: string, title: string) => {
    seedTask(tasks, {
      id,
      title,
      status: "idle",
      repoId: "repo-meterlab",
      parentId: ROUND,
      outcome: "Saved readings load back whole. The change waits for its merge.",
    });
    // Waiting for the person, the crewmate rests: a working one's row would take a line of the card.
    tasks.placement.setGate(id, { kind: "captain" });
    seedDelivery(tasks, id, {
      mode: "queue-pr",
      changeLabel: BRANCH,
      ci: "green",
      ciAt: now - 60 * 60_000,
      reviewVerdict: "pass",
      changeLines: { base: BASE, head: HEAD, added: 203, deleted: 20, at: now - 60 * 60_000 },
      risk: RISK,
    });
  };
  finished(TASK, "Load saved readings whole");
  const lines = Array.from(
    { length: 30 },
    (_, i) => `<li>Reading ${i + 1} keeps its unit, its time and the meter it came from.</li>`,
  );
  const merge: Card = {
    id: "card-meter-readings",
    taskId: TASK,
    author: "crewmate",
    meta: "Load saved readings whole",
    priority: 30,
    title: LONG_CARD_TITLE,
    risk: RISK,
    body: `<h2>Why</h2><p>A meter that restarts part way through a save should still load every reading back.</p><h2>What changed</h2><ul>${lines.join("")}</ul>${SETTLE_FACTS_OPEN}</div>`,
    status: "ready",
    createdAt: now,
    width: "wide",
    actions: [
      { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
      {
        id: "discard",
        label: "Discard",
        danger: true,
        effect: { kind: "settle", mode: "discard" },
      },
    ],
  };
  cards.upsert(merge);
  if (beside) {
    finished("task-meter-gauge", "Name the gauge's meter");
    cards.upsert({
      ...merge,
      id: "card-meter-gauge",
      taskId: "task-meter-gauge",
      meta: "Name the gauge's meter",
      priority: 10,
      title: FITTING_TITLE,
      body: `<h2>Why</h2><p>Two gauges read alike.</p><h2>What changed</h2><p>Each names its meter.</p>${SETTLE_FACTS_OPEN}</div>`,
    });
    finished("task-meter-past", "Load older readings whole");
    cards.upsert({
      ...merge,
      id: PAST_CARD,
      taskId: "task-meter-past",
      meta: "Load older readings whole",
      title: PAST_TITLE,
    });
    cards.resolve(PAST_CARD, "close");
    tasks.close("task-meter-past", {
      status: "done",
      reason: "answered",
      actor: "captain",
      text: "answered",
    });
  }
  cards.upsert({
    id: "card-meter-lamp",
    author: "firstmate",
    meta: "",
    priority: 20,
    title: SHORT_CARD_TITLE,
    body: `<p>${SHORT_CARD_TEXT}</p>`,
    status: "ready",
    actions: [
      { id: "keep", label: LAMP_CHOICE, default: true },
      { id: "off", label: "Turn it off" },
    ],
    createdAt: now,
  });
}

async function launchLaptop(
  options: LaunchOptions = {},
  seeded: "nothing" | "pictured" | "beside" = "nothing",
): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-laptop-card-");
  const dir = join(userDataDir, "meterlab");
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" });
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the meter");
  const db = openDatabase(userDataDir);
  try {
    seedProject(db, {
      id: "repo-meterlab",
      path: dir,
      name: "meterlab",
      setupKind: "init",
      origin: null,
      runsOn: null,
      delivery: "local-only",
      autonomy: false,
      rigor: "quick",
      addedAt: 1,
    });
    new SettingsStore(db).setRunbookStates({ "formal-verification": true });
    if (seeded !== "nothing")
      seedPicturedCards(
        new TaskService({ db, strict: true }),
        new CardStore(db),
        Date.now(),
        seeded === "beside",
      );
  } finally {
    db.close();
  }
  return launchApp({
    withMockProvider: true,
    scenarios: [laptopCards, cardFilesPack],
    userDataDir,
    ...options,
  });
}

async function askFor(page: Page, words: string): Promise<void> {
  const input = promptInput(page);
  await input.fill(`${SPAWN_PROMPT_MARKER} ${words}`);
  await input.press("Enter");
}

async function setSize(page: Page, size: UiSize): Promise<void> {
  await page.evaluate(async (next) => {
    const appearance = await window.infinitary.settings.getAppearance();
    await window.infinitary.settings.setAppearance({ ...appearance, size: next });
  }, size);
}

async function speak(page: Page, language: string): Promise<void> {
  await page.evaluate(async (next) => {
    const appearance = await window.infinitary.settings.getAppearance();
    await window.infinitary.settings.setAppearance({ ...appearance, language: next });
  }, language);
  await expect(page.locator("html")).toHaveAttribute("lang", language);
}

/** A scripted crewmate's long merge card, which it can show again, in the captain's window. */
async function commissionLongCard(launched: LaunchedApp): Promise<void> {
  const { page } = launched;
  await askFor(page, SHORT_CARD_MARKER);
  await expect(shownCard(page, SHORT_CARD_TITLE)).toBeVisible({ timeout: 60_000 });
  await askFor(page, `meterlab ${LONG_CARD_MARKER}`);
  await expect(() => showCard(page, LONG_CARD_TITLE)).toPass({ timeout: 60_000 });
  await showLongCard(launched);
}

/** The long merge card, shown and drawn in the captain's window, the short one behind it. */
async function showLongCard({ app, page }: LaunchedApp): Promise<void> {
  await showCard(page, LONG_CARD_TITLE);
  await expect(bodyIn(cardScroller(page)).locator("body")).toContainText(LONG_CARD_LATE);
  await setSize(page, CAPTAINS_SIZE);
  await resizeWindow(app, page, CAPTAINS_WINDOW);
  await stageAtRest(page);
}

/** The height of the shown card's own words in sight, in window px. */
const textInSight = (page: Page) =>
  settled(page, async () => {
    const words = await box(drawnFrameIn(cardScroller(page)));
    const sight = await box(cardScroller(page));
    const zoom = await page.evaluate(
      async () => ((await window.infinitary.settings.getAppearance()).size ?? 100) / 100,
    );
    const bottom = Math.min(words.y + words.height, sight.y + sight.height);
    return Math.max(0, bottom - Math.max(words.y, sight.y)) * zoom;
  });

/** How many lines the shown merge card's facts take: facts beside each other share one. */
const factLines = (page: Page, title = LONG_CARD_TITLE) =>
  settled(page, async () => {
    const strip = factsStrip(cardBody(page, title));
    const boxes: Rect[] = [];
    // The project's name leaves a shortened line and reads with the change's whole name.
    for (const fact of await strip.facts())
      if (await strip.cell(fact).isVisible()) boxes.push(await box(strip.cell(fact)));
    let lines = 0;
    let foot = Number.NEGATIVE_INFINITY;
    for (const each of boxes.sort((a, b) => a.y - b.y)) {
      if (each.y >= foot) lines += 1;
      foot = Math.max(foot, each.y + each.height);
    }
    return lines;
  });

const scrollTo = async (page: Page, top: number) => {
  await cardScroller(page).evaluate((body, to) => {
    body.scrollTop = to;
  }, top);
  await stageAtRest(page);
};

const messageBox = (page: Page) => page.locator("[data-prompt-dock]");
const counter = (page: Page) => page.locator("[data-card-pager-lane]");
/** The counter's own number, which stands in the middle of its taller lane. */
const counterWords = (page: Page) => counter(page).locator("[data-pager-number]");
/** The card's top once it stands still: what lifts it eases after the message box has grown. */
const cardTop = async (page: Page) => (await settled(page, () => box(cardSurface(page)))).y;
const backToTitle = (page: Page) => shownEntry(page).locator("[data-card-back-to-title]");
const metaLine = (page: Page) => shownEntry(page).locator("[data-card-meta]");
const reminder = (page: Page) => page.locator("[data-key-reminder]");

const box = async (target: ReturnType<Page["locator"]>): Promise<Rect> => {
  const found = await target.boundingBox();
  if (!found) throw new Error(`${target} has no box`);
  return found;
};

/** Where the counter and the message box stand. */
const places = (page: Page) =>
  settled(page, async () => ({
    counter: await box(counter(page)),
    messageBox: await box(messageBox(page)),
  }));

/** How far one line of the story stands under the window's top. */
const lineTop = (
  page: Page,
  words: string,
  frame: FrameLocator = cardBody(page, LONG_CARD_TITLE),
) => settled(page, async () => (await box(frame.getByText(words, { exact: true }))).y);

async function expectControlsWhole(page: Page, title = LONG_CARD_TITLE): Promise<void> {
  const boxes = await settled(page, async () => ({
    window: await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight })),
    card: await box(cardSurface(page)),
    input: await box(messageBox(page)),
    leave: await box(cardLeave(page)),
    choice: await box(await completionAction(page, title)),
    reply: await box(cardReply(page).field),
  }));
  for (const name of ["leave", "choice", "reply"] as const)
    expect(within(boxes[name], boxes.card), `${name} is cut off`).toEqual([]);
  expect(within(boxes.card, boxes.window), "the card leaves the window").toEqual([]);
  expect(boxes.card.y + boxes.card.height).toBeLessThanOrEqual(boxes.input.y);
}

test("a long merge card gets a laptop window's spare height, and nothing around it moves", async () => {
  test.setTimeout(240_000);
  const launched = await launchLaptop({ keys: "vim" }, "pictured");
  try {
    const { app, page } = launched;
    await showLongCard(launched);
    const title = shownEntry(page).locator("[data-card-title]");
    const meta = await metaLine(page).innerText();
    const facts = factsStrip(cardBody(page, LONG_CARD_TITLE));
    // The card measured is the captain's picture's: its From line, its chart, and nobody at work.
    await expect(shownEntry(page).locator("[data-card-asked-row]")).toBeVisible();
    await expect(riskChart(page).chart).toBeVisible();
    await expect(shownEntry(page).locator("[data-working-before-thread]")).toHaveCount(0);

    await test.step("the text in sight, as it opens and reading on", async () => {
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_AS_IT_OPENS);
      await expectControlsWhole(page);
      await expect(backToTitle(page)).toHaveCount(0);
      await picture(page, "merge-open");
      await scrollTo(page, 420);
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_READING_ON);
      await expectControlsWhole(page);
      await picture(page, "merge-read-on");
      if (evidence)
        await heroShot(app, page, { region: cardSurface(page), name: "laptop-card-height" });
    });

    await test.step("the title's name goes to the head's line, and a press or Enter brings the title back", async () => {
      await expect(backToTitle(page)).toHaveText(LONG_CARD_TITLE);
      await expect(metaLine(page)).toHaveText(LONG_CARD_TITLE);
      await backToTitle(page).click();
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(metaLine(page)).toHaveText(meta);
      await expect(backToTitle(page)).toHaveCount(0);
      await scrollTo(page, 420);
      await pressKey(backToTitle(page), "Enter");
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(metaLine(page)).toHaveText(meta);
      // The title goes a little at a time: its name waits until none of it is in sight.
      await scrollTo(page, 8);
      await expect(backToTitle(page)).toHaveCount(0);
      await scrollTo(page, 0);
    });

    await test.step("the merge facts take one line, the whole name on rest and on focus", async () => {
      const change = facts.cell("change");
      const whole = facts.rest("change");
      expect(await factLines(page)).toBe(1);
      expect(await change.evaluate((name) => name.scrollWidth > name.clientWidth)).toBe(true);
      await expect(whole).toBeHidden();
      // At rest the pointer reads it in the system's own tooltip, which no page can see drawn.
      await change.hover();
      await expect(change).toHaveAttribute("title", /^meterlab\s/);
      await expect(change).toHaveAttribute("title", new RegExp(`\\s${BRANCH}$`));
      await messageBox(page).hover();
      await focusOn(change);
      await expect(whole).toBeVisible();
      await expect(whole).toContainText(BRANCH);
      await expect(whole).toContainText("meterlab");
      await focusOn(cardReply(page).field);
      await expect(whole).toBeHidden();
    });

    await test.step("a hint stands over the message box and moves nothing", async () => {
      const before = await places(page);
      const next = page.getByRole("button", { name: "Next card", exact: true });
      await next.click();
      await next.click();
      await expect(reminder(page)).toHaveAttribute("data-key-hint-place", "line");
      await expect(shownCard(page, LONG_CARD_TITLE)).toBeVisible();
      await stageAtRest(page);
      const hint = await box(reminder(page));
      const during = await places(page);
      expect(during).toEqual(before);
      expect(intersects(hint, during.messageBox)).toBe(false);
      expect(intersects(hint, await box(counterWords(page)))).toBe(false);
      await picture(page, "key-hint");
      await pressWindowKey(app, "Shift");
      await expect(reminder(page)).toHaveCount(0);
      expect(await places(page)).toEqual(before);
    });

    await test.step("the keys that may follow the first of two stand there too", async () => {
      const before = await places(page);
      await focusOn(shownEntry(page));
      await pressWindowKey(app, "g");
      const keys = page.locator("[data-next-keys]");
      await expect(keys).toHaveAttribute("data-key-hint-place", "line");
      const strip = await box(keys);
      const during = await places(page);
      expect(during).toEqual(before);
      expect(intersects(strip, during.messageBox)).toBe(false);
      await picture(page, "next-keys");
      await pressWindowKey(app, "Escape");
      await expect(keys).toHaveCount(0);
    });

    await test.step("the cursor's keys stand there too", async () => {
      const before = await places(page);
      await focusOn(shownEntry(page));
      await pressWindowKey(app, "w");
      const keys = page.locator('[data-visual-keys="cursor"]');
      await expect(keys).toBeVisible();
      const strip = await box(keys);
      const during = await places(page);
      expect(during).toEqual(before);
      expect(intersects(strip, during.messageBox)).toBe(false);
      await picture(page, "cursor-keys");
      await pressWindowKey(app, "Escape");
      await expect(keys).toHaveCount(0);
    });

    await test.step("paging to a short card and back moves neither the counter nor the message box", async () => {
      await showCard(page, LONG_CARD_TITLE);
      await stageAtRest(page);
      const before = await places(page);
      await showCard(page, SHORT_CARD_TITLE);
      await stageAtRest(page);
      expect(await places(page)).toEqual(before);
      await showCard(page, LONG_CARD_TITLE);
      await stageAtRest(page);
      expect(await places(page)).toEqual(before);
    });

    await test.step("four typed lines keep the card's top and the line being read", async () => {
      await scrollTo(page, 420);
      const input = promptInput(page);
      const before = { top: await cardTop(page), line: await lineTop(page, READ) };
      const room = await textInSight(page);
      await input.fill("one\ntwo\nthree\nfour");
      await stageAtRest(page);
      expect(await cardTop(page)).toBeCloseTo(before.top, 0);
      expect(await lineTop(page, READ)).toBeCloseTo(before.line, 0);
      await expectControlsWhole(page);
      await picture(page, "four-lines");
      await input.fill("");
      await stageAtRest(page);
      expect(await textInSight(page)).toBe(room);
      expect(await lineTop(page, READ)).toBeCloseTo(before.line, 0);
    });

    await test.step("a notice stands whole under the box, and the card's top stays", async () => {
      const top = await cardTop(page);
      await pastePictures(promptInput(page), [
        { name: "huge.png", bytes: TURN_IMAGE_MAX_BYTES + 1 },
      ]);
      const notice = page.locator('[data-composer-notice="picture-too-big"]');
      await expect(notice).toBeVisible();
      await stageAtRest(page);
      const shown = await settled(page, async () => ({
        notice: await box(notice),
        input: await box(messageBox(page)),
        window: await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight })),
      }));
      expect(within(shown.notice, shown.window)).toEqual([]);
      expect(shown.notice.y).toBeGreaterThanOrEqual(shown.input.y + shown.input.height);
      expect(await cardTop(page)).toBeCloseTo(top, 0);
      await expectControlsWhole(page);
      await picture(page, "notice");
      const next = page.getByRole("button", { name: "Next card", exact: true });
      await next.click();
      await next.click();
      await expect(reminder(page)).toBeVisible();
      await stageAtRest(page);
      const hint = await box(reminder(page));
      expect(intersects(hint, await box(notice)), "a hint beside a notice").toBe(false);
      expect(intersects(hint, await box(messageBox(page)))).toBe(false);
      await pressWindowKey(app, "Shift");
      await expect(reminder(page)).toHaveCount(0);
      await notice.getByRole("button").click();
      await expect(notice).toHaveCount(0);
    });

    await test.step("beside a thread the facts take one line, and in a narrow window a second, never a third", async () => {
      await showCard(page, LONG_CARD_TITLE);
      const { field } = cardReply(page);
      await field.fill(THREAD_WORDS);
      await field.press("Enter");
      await expect(shownEntry(page).getByText(THREAD_WORDS)).toBeVisible();
      await stageAtRest(page);
      expect(await factLines(page)).toBe(1);
      await expectControlsWhole(page);
      await picture(page, "facts-thread");
      // Here the states and the counts would leave the name some 70 px.
      await resizeWindow(app, page, { width: 1000, height: CAPTAINS_WINDOW.height });
      await stageAtRest(page);
      expect(await factLines(page)).toBe(2);
      await expectControlsWhole(page);
      await picture(page, "facts-thread-narrow");
    });
  } finally {
    await launched.close();
  }
});

/** A line in sight once the title is not, and the word Find looks for in it. */
const READ = "Reading 9 keeps its unit, its time and the meter it came from.";

test("the line being read stays through a resize, a revision, Find and quoting", async () => {
  test.setTimeout(240_000);
  const launched = await launchLaptop();
  try {
    const { app, page } = launched;
    await commissionLongCard(launched);
    const frame = cardBody(page, LONG_CARD_TITLE);
    await scrollTo(page, 420);
    const under = async () => (await lineTop(page, READ)) - (await box(cardScroller(page))).y;

    await test.step("over the first mate's reply a hint takes the line of the person's own words", async () => {
      const before = await places(page);
      const next = page.getByRole("button", { name: "Next card", exact: true });
      await next.click();
      await next.click();
      await expect(reminder(page)).toHaveAttribute("data-key-hint-place", "words");
      await expect(shownCard(page, LONG_CARD_TITLE)).toBeVisible();
      await stageAtRest(page);
      const hint = await box(reminder(page));
      const reply = page.locator(
        '[data-last-turn-pair]:not([data-older], [data-leaving]) [data-last-turn-bubble="firstmate"]',
      );
      expect(intersects(hint, await box(reply))).toBe(false);
      expect(intersects(hint, await box(counterWords(page)))).toBe(false);
      expect(await places(page)).toEqual(before);
      await picture(page, "key-hint-over-reply");
      await pressWindowKey(app, "Shift");
      await expect(reminder(page)).toHaveCount(0);
      await scrollTo(page, 420);
    });

    await test.step("a resized window", async () => {
      const before = await under();
      await resizeWindow(app, page, { width: 1482, height: 800 });
      await stageAtRest(page);
      expect(await under()).toBeCloseTo(before, 0);
      await resizeWindow(app, page, CAPTAINS_WINDOW);
      await stageAtRest(page);
      expect(await under()).toBeCloseTo(before, 0);
    });

    await test.step("Find reaches the title and the words, and leaves the place", async () => {
      await pressWindowKey(app, "f", ["meta"]);
      const field = shownEntry(page).locator("[data-card-find-field]");
      const count = shownEntry(page).locator("[data-card-find-count]");
      const title = shownEntry(page).locator("[data-card-title]");
      await expect(field).toBeFocused();
      await typeInto(field, "part way");
      await expect(count).toHaveText(m.uiCardFindCount({ current: "1", total: "2" }));
      await expect(title).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Enter");
      await expect(count).toHaveText(m.uiCardFindCount({ current: "2", total: "2" }));
      await expect(frame.getByText("should still load every reading back")).toBeInViewport();
      await page.keyboard.press("Escape");
      await scrollTo(page, 420);
    });

    await test.step("selected words offer a note beside them", async () => {
      const line = frame.getByText(READ, { exact: true });
      await focusOn(frame.owner());
      await line.evaluate((shown) => {
        const range = document.createRange();
        range.selectNodeContents(shown);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
      await line.dispatchEvent("pointerup");
      const annotate = page.getByRole("button", { name: /^Annotate/ });
      await expect(annotate).toBeInViewport({ ratio: 1 });
      await pressKey(frame.locator("body"), "Escape");
      await expect(annotate).toHaveCount(0);
    });

    await test.step("a revision that adds a line and a revised line above it", async () => {
      const { field } = cardReply(page);
      await field.fill(LONG_CARD_REPLY);
      await stageAtRest(page);
      await field.press("Enter");
      await expect(frame.getByText(LONG_CARD_ADDED, { exact: true })).toBeAttached({
        timeout: 60_000,
      });
      await stageAtRest(page);
      await expect(frame.getByText(READ, { exact: true })).toBeInViewport({ ratio: 1 });
      await expectControlsWhole(page);
      await picture(page, "thread-open");
    });

    await test.step("beside the thread the words have at least the room they had, and the facts at most two lines", async () => {
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_BEFORE.thread);
      expect(await factLines(page)).toBeLessThanOrEqual(2);
    });
  } finally {
    await launched.close();
  }
});

test("a taller window never shows less of the card, at any Size", async () => {
  test.setTimeout(240_000);
  const launched = await launchLaptop();
  try {
    const { app, page } = launched;
    await commissionLongCard(launched);
    const textAt = async (size: UiSize, window: { width: number; height: number }) => {
      await setSize(page, size);
      await resizeWindow(app, page, window);
      await stageAtRest(page);
      await expectControlsWhole(page);
      return textInSight(page);
    };
    // At Size 80% the last window is 1,262 px tall to the page.
    for (const size of [100, 80] as const) {
      let shorter = 0;
      for (const height of [720, 800, 860, 945, 1010]) {
        const text = await textAt(size, { width: 1512, height });
        expect(text, `${height} at ${size}%`).toBeGreaterThanOrEqual(shorter);
        shorter = text;
      }
    }

    // Across the usual screens too, in the page's own px: 1,920 × 1,050 is a page this window
    // reaches at Size 80%, on a screen too small for it.
    let smaller = 0;
    for (const { size, width, height } of [
      { size: 100, width: 1280, height: 720 },
      { size: 100, width: 1440, height: 900 },
      { size: 100, width: 1512, height: 945 },
      { size: 80, width: 1536, height: 840 },
    ] as const) {
      const text = (await textAt(size, { width, height })) / (size / 100);
      expect(text, `${width} × ${height} at ${size}%`).toBeGreaterThanOrEqual(smaller);
      smaller = text;
    }

    await textAt(80, { width: 1512, height: 1010 });
    // From 1,248 px tall the message box keeps all 24 px under it (docs/renderer.md, "Short
    // windows"), too little for a hint, which stands over the reply there and covers no count.
    const tall = await settled(page, async () => {
      const input = await box(messageBox(page));
      return (await page.evaluate(() => innerHeight)) - input.y - input.height;
    });
    // To the nearest px a page at Size 80% can stand on.
    expect(Math.abs(tall - 24)).toBeLessThan(1);
    const next = page.getByRole("button", { name: "Next card", exact: true });
    await next.click();
    await expect(reminder(page)).toHaveAttribute("data-key-hint-place", "words");
    expect(intersects(await box(reminder(page)), await box(messageBox(page)))).toBe(false);
    expect(intersects(await box(reminder(page)), await box(counterWords(page)))).toBe(false);
    await pressWindowKey(app, "Shift");
    await showCard(page, LONG_CARD_TITLE);

    expect(await textAt(125, CAPTAINS_WINDOW)).toBeGreaterThan(0);
    await picture(page, "size-125");
    expect(await textAt(150, CAPTAINS_WINDOW)).toBeGreaterThan(0);
    await picture(page, "size-150");
  } finally {
    await launched.close();
  }
});

test("a card with files, no card, and a right-to-left window keep the room too", async () => {
  test.setTimeout(240_000);
  const launched = await launchLaptop({}, "beside");
  try {
    const { app, page } = launched;
    await showLongCard(launched);

    await test.step("a merge card that fits keeps its facts whole", async () => {
      await showCard(page, FITTING_TITLE);
      await stageAtRest(page);
      const scroller = cardScroller(page);
      expect(await scroller.evaluate((body) => body.scrollHeight <= body.clientHeight)).toBe(true);
      const facts = factsStrip(cardBody(page, FITTING_TITLE));
      const change = facts.cell("change");
      await expect(change).toContainText(BRANCH);
      expect(await change.evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
      expect(await factLines(page, FITTING_TITLE)).toBe(2);
      await expectControlsWhole(page, FITTING_TITLE);
      await picture(page, "merge-fits");
      await showCard(page, LONG_CARD_TITLE);
      await stageAtRest(page);
    });

    await test.step("both side panels open behind the card", async () => {
      const saved = await page.evaluate(() => window.infinitary.settings.getLayout());
      await page.evaluate(
        (layout) =>
          window.infinitary.settings.setLayout({
            ...layout,
            collapsedPanels: { ...layout.collapsedPanels, activity: false, now: false },
          }),
        saved,
      );
      const panels = ["activity", "now"].map((id) => page.locator(`[data-side-panel="${id}"]`));
      for (const panel of panels) {
        await expect(panel).not.toHaveAttribute("data-side-panel-collapsed", "");
        // Beside a wide card this window has no room for an open panel: it slides out of sight.
        await expect(panel).toBeHidden();
      }
      await stageAtRest(page);
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_BEFORE.rails);
      await expectControlsWhole(page);
      await picture(page, "side-panels");
      await page.evaluate((layout) => window.infinitary.settings.setLayout(layout), saved);
      await stageAtRest(page);
    });

    await test.step("a past merge card's title and chart leave with its words", async () => {
      await page.evaluate((id) => window.infinitary.cards.showPast(id), PAST_CARD);
      await expect(shownCard(page, PAST_TITLE)).toBeVisible();
      await stageAtRest(page);
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_BEFORE.past);
      await picture(page, "past-open");
      await scrollTo(page, 420);
      await expect(riskChart(page).chart).not.toBeInViewport();
      await expect(backToTitle(page)).toHaveText(PAST_TITLE);
      await picture(page, "past-read-on");
      await cardLeave(page).click();
      await showCard(page, LONG_CARD_TITLE);
      await stageAtRest(page);
    });

    await test.step("right to left", async () => {
      await speak(page, "ar");
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await stageAtRest(page);
      expect(await textInSight(page)).toBeGreaterThanOrEqual(TEXT_AS_IT_OPENS);
      await expectControlsWhole(page);
      await scrollTo(page, 420);
      const name = await box(backToTitle(page));
      // The head's line starts at the right, so the task's key stands right of the title's name.
      const key = await box(cardSurface(page).locator("[data-card-key]"));
      expect(key.x).toBeGreaterThanOrEqual(name.x + name.width);
      // The change's name reads left to right, so its start stays and its end is cut.
      const change = factsStrip(bodyIn(cardScroller(page))).cell("change");
      const start = await change.evaluate((name) => {
        const text = document.createTreeWalker(name, NodeFilter.SHOW_TEXT).nextNode() as Text;
        const first = document.createRange();
        first.setStart(text, 0);
        first.setEnd(text, 1);
        return first.getBoundingClientRect().left - name.getBoundingClientRect().left;
      });
      expect(start).toBeGreaterThanOrEqual(0);
      await picture(page, "right-to-left");
      await speak(page, "en");
      await stageAtRest(page);
    });

    await test.step("a hint takes the line of the last choice, which comes back after it", async () => {
      await showCard(page, SHORT_CARD_TITLE);
      await shownEntry(page).getByRole("button", { name: LAMP_CHOICE }).click();
      await expect(shownCard(page, SHORT_CARD_TITLE)).toHaveCount(0);
      await showCard(page, LONG_CARD_TITLE);
      const line = page
        .locator('[data-card-round="choice"]:not([data-older], [data-leaving])')
        .locator('[data-last-turn-bubble="you"]')
        .locator("xpath=..");
      await expect(line).toContainText(LAMP_CHOICE);
      await pressWindowKey(app, "Shift");
      await expect(reminder(page)).toHaveCount(0);
      await expect(line).toHaveCSS("opacity", "1");
      await stageAtRest(page);
      const before = await places(page);
      const next = page.getByRole("button", { name: "Next card", exact: true });
      await next.click();
      await next.click();
      await expect(reminder(page)).toHaveAttribute("data-key-hint-place", "line");
      await expect(line).toHaveCSS("opacity", "0");
      const during = await places(page);
      expect(during).toEqual(before);
      expect(intersects(await box(reminder(page)), during.messageBox)).toBe(false);
      await picture(page, "key-hint-over-choice");
      await pressWindowKey(app, "Shift");
      await expect(reminder(page)).toHaveCount(0);
      await expect(line).toHaveCSS("opacity", "1");
      await expect(shownCard(page, LONG_CARD_TITLE)).toBeVisible();
    });

    await test.step("no card up: the message box keeps its place", async () => {
      const { messageBox: before } = await places(page);
      for (const title of [LONG_CARD_TITLE, FITTING_TITLE]) {
        await expect(shownCard(page, title)).toBeVisible();
        await cardLeave(page).click();
      }
      await expect(cardSurface(page)).toHaveCount(0);
      expect(await settled(page, () => box(messageBox(page)))).toEqual(before);
      await pressWindowKey(app, "Shift");
      // A closed card fades before it goes.
      await expect(page.locator("[data-response-card]")).toHaveCount(0);
      await picture(page, "no-card");
    });

    await test.step("a card with five files", async () => {
      await askFor(page, CARD_FILES_PACK_PROMPT_MARKER);
      await crewCardReady(page, CARD_FILES_PACK_TITLE);
      await stageAtRest(page);
      const boxes = await settled(page, async () => ({
        files: await box(shownEntry(page).locator("[data-card-files-count]")),
        card: await box(cardSurface(page)),
        input: await box(messageBox(page)),
      }));
      // Its few words all show beside the files.
      const scroller = cardScroller(page);
      expect(await scroller.evaluate((body) => body.scrollHeight <= body.clientHeight)).toBe(true);
      expect(within(boxes.files, boxes.card)).toEqual([]);
      expect(boxes.card.y + boxes.card.height).toBeLessThanOrEqual(boxes.input.y);
      await picture(page, "files");
    });
  } finally {
    await launched.close();
  }
});
