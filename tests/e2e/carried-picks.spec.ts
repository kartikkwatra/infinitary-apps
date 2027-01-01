import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { type MockProviderServer, startMockProvider } from "./mockProvider";
import { heroShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  AFTER_PAIR,
  AGAIN,
  ASK_AGAIN_PROMPT,
  type AskedCard,
  BOATS,
  CREW_AGAIN,
  CREW_ASKS_AGAIN_PROMPT,
  CREW_ASKS_PROMPT,
  CREW_FIRST,
  carriedPicks,
  crewCarriedPicks,
  EXTRAS,
  FIRST,
  HARBOURS,
  ONCE_MORE,
  PAIR,
  SURVEY_TASK,
  surveyBody,
} from "./scenarios/carriedPicks";
import {
  broughtOver,
  clickInBody,
  expectCardSeen,
  expectEndedCard,
  expectNoCard,
  sendAnswers,
  showCard,
  shownEntry,
  stageAtRest,
  unsentLine,
} from "./stack";
import { pressWindowKey } from "./windowKeys";

/**
 * A question asked again starts with the picks left unsent on the card that
 * ended, marked as brought over, and one key clears them (INF-19801's
 * approved plan, part carry-picks, and the captain's answer to it: "Filled
 * with your earlier picks, marked as brought over";
 * docs/card-authoring.md, "A question asked again"). The real first mate
 * and crewmate turns, `close_card`, `emit_card`, window, database and
 * restart run; the stand-in supplies only the agents' words.
 *
 * Data: one task's survey question, asked three times, whose boats gain one
 * more after the first; the same question on two cards up at once; and a
 * crewmate's own. Completion signal: each new card's own picks and line, the
 * ended cards' counts, the saved drafts, the answers a press recorded and
 * what its author was then sent.
 */
const [NORTH, SOUTH] = HARBOURS;
const [TIDE_TABLE, DEPTH_CHART] = EXTRAS;

/** One option by its words; the extras' Default is named with its pill. */
type Titled = Pick<AskedCard, "title">;
const option = (page: Page, card: Titled, role: "radio" | "checkbox", name: string) =>
  cardBody(page, card.title).getByRole(role, { name });

const picked = (page: Page, card: Titled) =>
  cardBody(page, card.title)
    .locator("input:checked")
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

/** What the first mate's computer keeps picked on the card, by question. */
const saved = (page: Page, card: Titled) =>
  page.evaluate(async (title) => {
    const id = (await window.infinitary.cards.list()).find((one) => one.title === title)?.id;
    const draft = (await window.infinitary.cards.drafts?.())?.find((one) => one.cardId === id);
    return Object.fromEntries(
      (draft?.answers ?? [])
        .filter((answer) => !answer.skipped && answer.values.length > 0)
        .map((answer) => [answer.name, answer.values]),
    );
  }, card.title);

/** The window has saved what is picked on the shown card: it sends picks after a short quiet. */
async function expectPicksSaved(page: Page, card: Titled) {
  const picks = (await picked(page, card)).sort();
  await expect
    .poll(async () =>
      Object.values(await saved(page, card))
        .flat()
        .sort(),
    )
    .toEqual(picks);
}

/** Sends the captain's words, which bring the card `next` up, and shows it. */
async function askFor(page: Page, words: string, next: Titled) {
  await promptInput(page).fill(words);
  await promptInput(page).press("Enter");
  await expect
    .poll(
      () =>
        page.evaluate(
          async (title) =>
            (await window.infinitary.cards.list()).some((one) => one.title === title),
          next.title,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await showCard(page, next.title);
  await expectCardSeen(page, next.title);
}

/** Asks the first mate to ask `card` again, once what is picked there is saved. */
async function askAgain(page: Page, card: AskedCard, next: AskedCard) {
  await expectPicksSaved(page, card);
  await askFor(page, `${ASK_AGAIN_PROMPT} ${card.id}`, next);
}

function seedCards(dir: string, cards: readonly AskedCard[]) {
  const db = openDatabase(dir);
  try {
    seedTask(new TaskService({ db }), {
      id: SURVEY_TASK,
      title: "Survey the harbour",
      status: "idle",
    });
    const store = new CardStore(db);
    for (const { id, title } of cards)
      store.upsert({
        id,
        taskId: SURVEY_TASK,
        author: "firstmate",
        meta: "firstmate",
        title,
        priority: 20,
        status: "ready",
        createdAt: Date.now(),
        body: surveyBody(BOATS),
        actions: [
          { id: "start", label: "Start the survey", default: true },
          { id: "later", label: "Not now" },
        ],
      });
  } finally {
    db.close();
  }
}

/** The author is sent the press, `told` in its request, and nothing any agent was sent says a pick was brought over. */
async function expectAuthorToldOnlyThePress(provider: MockProviderServer, told: string) {
  await expect
    .poll(() => provider.requestBodies().some((body) => body.includes(told)), { timeout: 30_000 })
    .toBe(true);
  expect(provider.allRequestBodies().join("\n")).not.toMatch(/brought.?over/i);
}

test("a question asked again starts with the picks left on the card that ended, which one key clears and a press sends", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-carried-picks-");
  seedCards(userDataDir, [FIRST]);
  const provider = await startMockProvider({ scenarios: [carriedPicks] });
  let launched = await launchApp({ userDataDir, reuseMockProvider: provider });
  const evidence = (name: string) => test.info().outputPath("evidence", name);

  try {
    await test.step("the new card starts with the picks whose questions it asks unchanged, and says so", async () => {
      const { app, page } = launched;
      await showCard(page, FIRST.title);
      await expectCardSeen(page, FIRST.title);
      await clickInBody(option(page, FIRST, "radio", SOUTH));
      await clickInBody(option(page, FIRST, "radio", BOATS[0]));
      await clickInBody(option(page, FIRST, "checkbox", DEPTH_CHART));
      await expect(broughtOver(page).line).toHaveCount(0);

      await askAgain(page, FIRST, AGAIN);
      // The boat has one more to pick now, so nothing is picked there.
      await expect
        .poll(() => picked(page, AGAIN))
        .toEqual(["south-basin", "tide-table", "depth-chart"]);
      await expect(broughtOver(page).line).toHaveText(m.cardBroughtOver({ count: 2 }));
      await expect(broughtOver(page).clear).toBeEnabled();
      await stageAtRest(page);
      await windowShot(page, evidence("brought-over-window.png"));
      await heroShot(app, page, {
        region: shownEntry(page),
        name: "carried-picks",
        dir: test.info().outputPath("evidence"),
      });
    });

    await test.step("the new card still holds them, and says so, after a restart", async () => {
      await launched.close();
      launched = await launchApp({ userDataDir, reuseMockProvider: provider });
      const { page } = launched;
      await showCard(page, AGAIN.title);
      await expect
        .poll(() => picked(page, AGAIN))
        .toEqual(["south-basin", "tide-table", "depth-chart"]);
      await expect(broughtOver(page).line).toHaveText(m.cardBroughtOver({ count: 2 }));
    });

    await test.step("the ended card counts only the pick that stayed there", async () => {
      const { page } = launched;
      await showCard(page, FIRST.title);
      await expectEndedCard(page, FIRST.title);
      await expect(unsentLine(page)).toHaveText(m.cardEndedUnsentPicks({ count: 1 }));
      await expect(sendAnswers(page)).toBeVisible();
      await expect(broughtOver(page).line).toHaveCount(0);
      await stageAtRest(page);
      await windowShot(page, evidence("ended-window.png"));
    });

    await test.step("the key clears them and not the person's own pick, and the extras show and would send their Default again", async () => {
      const { app, page } = launched;
      await showCard(page, AGAIN.title);
      await clickInBody(option(page, AGAIN, "radio", "Tug"));
      await expect(broughtOver(page).line).toHaveText(m.cardBroughtOver({ count: 2 }));
      await pressWindowKey(app, "z", ["meta", "alt"]);
      await expect(broughtOver(page).line).toHaveCount(0);
      await expect(broughtOver(page).clear).toHaveCount(0);
      await expect.poll(() => picked(page, AGAIN)).toEqual(["tug"]);
      await expect(cardBody(page, AGAIN.title).locator("input[data-inf-default-ring]")).toHaveValue(
        "tide-table",
      );
      await expect.poll(() => saved(page, AGAIN)).toEqual({ boat: ["tug"] });
      await stageAtRest(page);
      await windowShot(page, evidence("cleared-window.png"));
    });

    await test.step("picks brought over are sent like any other", async () => {
      const { page } = launched;
      await clickInBody(option(page, AGAIN, "radio", NORTH));
      await clickInBody(option(page, AGAIN, "checkbox", TIDE_TABLE));
      await askAgain(page, AGAIN, ONCE_MORE);
      await expect
        .poll(() => picked(page, ONCE_MORE))
        .toEqual(["north-basin", "tug", "tide-table"]);
      await expect(broughtOver(page).line).toHaveText(m.cardBroughtOver({ count: 3 }));
      await shownEntry(page).getByRole("button", { name: "Start the survey" }).click();
      await expectNoCard(page, ONCE_MORE.title);
      // Nothing was left on the card before it.
      await expectEndedCard(page, AGAIN.title);
      await expect(sendAnswers(page)).toHaveCount(0);
      await expectAuthorToldOnlyThePress(provider, "Start the survey\\nChoice on");
    });
  } finally {
    await launched.close();
    await provider.close();
  }
  const sent = readSavedData(userDataDir, (kept) =>
    kept
      .prepare<[string], { chosen_action: string; answers_json: string }>(
        "SELECT chosen_action, answers_json FROM cards WHERE id = ?",
      )
      .get(ONCE_MORE.id),
  );
  expect(sent?.chosen_action).toBe("start");
  expect(JSON.parse(sent?.answers_json ?? "null")).toEqual([
    { name: "harbour", values: ["north-basin"], labels: [NORTH], changed: true },
    { name: "boat", values: ["tug"], labels: ["Tug"], changed: true },
    { name: "extras", values: ["tide-table"], labels: [TIDE_TABLE], changed: false },
  ]);
});

test("two cards that ended with a pick for the same question bring nothing over, and both keep theirs", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-carried-picks-pair-");
  seedCards(userDataDir, PAIR);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [carriedPicks],
  });
  const { page } = launched;
  try {
    for (const [at, card] of PAIR.entries()) {
      await showCard(page, card.title);
      await expectCardSeen(page, card.title);
      await clickInBody(option(page, card, "radio", HARBOURS[at] ?? SOUTH));
      await expectPicksSaved(page, card);
    }
    await askFor(
      page,
      PAIR.map((card) => `${ASK_AGAIN_PROMPT} ${card.id}`).join(" and "),
      AFTER_PAIR,
    );
    await expect(option(page, AFTER_PAIR, "radio", SOUTH)).toBeVisible();
    expect(await picked(page, AFTER_PAIR)).toEqual([]);
    expect(await saved(page, AFTER_PAIR)).toEqual({});
    await expect(broughtOver(page).line).toHaveCount(0);
    for (const card of PAIR) {
      await showCard(page, card.title);
      await expectEndedCard(page, card.title);
      await expect(unsentLine(page)).toHaveText(m.cardEndedUnsentPicks({ count: 1 }));
    }
  } finally {
    await launched.close();
  }
});

test("a question a crewmate asks again starts with the pick left on its ended card, and the crewmate hears only the press", async () => {
  test.setTimeout(120_000);
  const launched = await launchApp({
    userDataDir: scratchDir("infinitary-carried-picks-crew-"),
    withMockProvider: true,
    scenarios: [crewCarriedPicks],
  });
  const { mockProvider, page } = launched;
  if (!mockProvider) throw new Error("no stand-in provider");
  const [first, again] = [{ title: CREW_FIRST }, { title: CREW_AGAIN }];
  try {
    await askFor(page, CREW_ASKS_PROMPT, first);
    await clickInBody(option(page, first, "radio", SOUTH));
    await clickInBody(option(page, first, "radio", BOATS[1]));
    await expectPicksSaved(page, first);
    await askFor(page, CREW_ASKS_AGAIN_PROMPT, again);
    await expect.poll(() => picked(page, again)).toEqual(["south-basin", "survey-launch"]);
    await expect(broughtOver(page).line).toHaveText(m.cardBroughtOver({ count: 2 }));
    await shownEntry(page).getByRole("button", { name: "Start the survey" }).click();
    await expectNoCard(page, CREW_AGAIN);
    await expectAuthorToldOnlyThePress(mockProvider, 'the user chose \\"Start the survey\\"');
  } finally {
    await launched.close();
  }
});
