import { expect, type Page, test } from "@playwright/test";
import { CardDrafts } from "../../src/core/orchestrator/cardDrafts";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { NOTE_COMMENT_LABEL } from "../../src/shared/cardNotes";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { startMockProvider } from "./mockProvider";
import { heroShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  BUOYS,
  endedCardPicks,
  SURVEY,
  TIDES,
  WITHDRAW_PROMPT,
  type WithdrawnCard,
} from "./scenarios/endedCardPicks";
import {
  PUT_OFF_CAPTAIN_LINE,
  PUT_OFF_CARD_TITLE,
  PUT_OFF_PROMPT_MARKER,
  threadPutOff,
} from "./scenarios/threadPutOff";
import {
  cardLeave,
  cardReply,
  clickInBody,
  expectCardSeen,
  expectEndedCard,
  expectNoCard,
  noteDone,
  sendAnswers,
  showCard,
  shownCard,
  shownEntry,
  unsentLine,
} from "./stack";
import { focusOn, pressKey, pressWindowKey, runFromSearch } from "./windowKeys";

/**
 * What the captain entered on a card stays theirs until they send it or
 * close the card, however the card ended (docs/card-authoring.md, "What you
 * left on a card that ended"). The intent is an outside report: a person
 * lost the unsent picks on eight cards when their author withdrew them. The
 * real first mate turn, `close_card`, window, database and restart run; the
 * stand-in supplies only the first mate's words.
 *
 * Data: three first mate cards. Completion signal: the ended card's own
 * picks, field, count line and buttons, its thread's one new message, and
 * the drafts and requests kept after the app quit.
 */
const BEFORE = "After the morning ";
const WHILE = "tide, and keep the header row";
const NOTE = "Is it free on Friday too?";

function seedCard(dir: string, card: WithdrawnCard, body: string, action: string) {
  const db = openDatabase(dir);
  try {
    new CardStore(db).upsert({
      id: card.id,
      author: "firstmate",
      meta: "firstmate",
      title: card.title,
      priority: 20,
      status: "ready",
      createdAt: Date.now(),
      body,
      actions: [{ id: "go", label: action, default: true }],
    });
  } finally {
    db.close();
  }
}

const choice = (name: string, legend: string, options: readonly string[]) =>
  `<fieldset><legend>${legend}</legend>${options
    .map(
      (label) =>
        `<label><input type="radio" name="${name}" value="${label.toLowerCase().replaceAll(" ", "-")}"> ${label}</label>`,
    )
    .join("")}</fieldset>`;

const listed = (page: Page, card: WithdrawnCard) =>
  page.evaluate(
    async (id) => (await window.infinitary.cards.list()).find((entry) => entry.id === id),
    card.id,
  );

async function withdraw(page: Page, ...cards: WithdrawnCard[]) {
  await promptInput(page).fill(
    cards.map((card) => `${WITHDRAW_PROMPT} ${card.subject}`).join(" and "),
  );
  await promptInput(page).press("Enter");
}

const radio = (page: Page, card: WithdrawnCard, name: string) =>
  cardBody(page, card.title).getByRole("radio", { name, exact: true });
const tideTable = (page: Page) =>
  cardBody(page, SURVEY.title).getByRole("checkbox", { name: "Keep the tide table", exact: true });

test("a card its author withdraws keeps the picks and words entered on it until they are sent and the card is closed", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-ended-card-picks-");
  seedCard(
    userDataDir,
    SURVEY,
    `<p>You asked me to plan the harbour survey. The boat is free on Thursday.</p>${choice("harbour", "Which harbour?", ["North Basin", "South Basin"])}<label><input type="checkbox" name="tide" value="yes"> Keep the tide table</label>`,
    "Start the survey",
  );
  const provider = await startMockProvider({ scenarios: [endedCardPicks] });
  let launched = await launchApp({ userDataDir, reuseMockProvider: provider });
  const evidence = (name: string) => test.info().outputPath("evidence", name);

  const expectKept = async (page: Page) => {
    await expect(radio(page, SURVEY, "South Basin")).toBeChecked();
    await expect(tideTable(page)).toBeChecked();
    await expect(cardReply(page).field).toHaveValue(BEFORE + WHILE);
    await expect(unsentLine(page)).toHaveText(m.cardEndedUnsentPicks({ count: 2 }));
    await expect(sendAnswers(page)).toBeEnabled();
    await expect(noteDone(page)).toBeVisible();
  };

  try {
    await test.step("the author withdraws the card while the captain is typing on it", async () => {
      const { page } = launched;
      await showCard(page, SURVEY.title);
      await expectCardSeen(page, SURVEY.title);
      await clickInBody(radio(page, SURVEY, "South Basin"));
      await clickInBody(tideTable(page));
      await cardReply(page).field.pressSequentially(BEFORE);
      await withdraw(page, SURVEY);
      const { field } = cardReply(page);
      await expect.poll(() => provider.heldThreadAnswers()).toBe(1);
      // Keys land before the card ends, as it ends and after it, with the caret never set again:
      // the field moves beside the card then, and takes the caret with it.
      await field.pressSequentially(WHILE.slice(0, 5));
      provider.releaseThreadAnswer();
      await field.pressSequentially(WHILE.slice(5, -5), { delay: 40 });
      await expectEndedCard(page, SURVEY.title, { timeout: 30_000 });
      await field.pressSequentially(WHILE.slice(-5));
      await expectKept(page);
      await windowShot(page, evidence("ended-window.png"));
      await heroShot(launched.app, page, {
        region: shownEntry(page),
        name: "ended-card-picks",
        dir: test.info().outputPath("evidence"),
      });
    });

    await test.step("the ended card still holds them after a restart", async () => {
      await launched.close();
      launched = await launchApp({ userDataDir, reuseMockProvider: provider });
      await expectEndedCard(launched.page, SURVEY.title);
      await expectKept(launched.page);
    });

    await test.step("the first key sends them with a queued note as one reply, and the card stays with Close alone", async () => {
      const { app, page } = launched;
      const body = cardBody(page, SURVEY.title).locator("body");
      await runFromSearch(app, page, "cards.point-at");
      await pressKey(body, "ArrowDown");
      await pressKey(body, "Enter");
      const comment = page.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
      await comment.fill(NOTE);
      await pressKey(comment, "Enter");
      await expect(shownEntry(page).locator("[data-card-thread]")).toContainText(NOTE);
      await expectKept(page);
      expect(provider.allRequestBodies().filter((body) => body.includes(WHILE))).toEqual([]);
      await pressWindowKey(app, "1", ["meta"]);
      await expect(sendAnswers(page)).toHaveCount(0);
      await expect(unsentLine(page)).toHaveCount(0);
      await expect(cardReply(page).field).toHaveValue("");
      const replies = await page.evaluate(
        async (id) =>
          (await window.infinitary.cards.thread(id)).messages.filter(
            (message) => message.who === "captain",
          ),
        SURVEY.id,
      );
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({
        text: BEFORE + WHILE,
        notes: [expect.objectContaining({ comment: NOTE })],
        answers: expect.arrayContaining([
          expect.objectContaining({ name: "harbour", values: ["south-basin"] }),
          expect.objectContaining({ name: "tide", values: ["yes"] }),
        ]),
      });
      await expect
        .poll(() => provider.requestBodies().some((body) => body.includes(WHILE)))
        .toBe(true);
      await expect(shownCard(page, SURVEY.title)).toBeVisible();
      await windowShot(page, evidence("ended-sent.png"));
    });

    await test.step("Close takes the card and what it kept", async () => {
      await noteDone(launched.page).click();
      await expectNoCard(launched.page, SURVEY.title);
    });
  } finally {
    await launched.close();
    await provider.close();
  }
  expect(readSavedData(userDataDir, (db) => new CardDrafts(db, () => {}).read())).toEqual([]);
});

test("a withdrawn card put aside stays put aside only while it holds the captain's own unsent entries", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-ended-card-aside-");
  seedCard(
    userDataDir,
    TIDES,
    choice("table", "Which tide table?", ["Harbour office", "Coast guard"]),
    "Use this table",
  );
  seedCard(
    userDataDir,
    BUOYS,
    choice("color", "Which color?", ["Red", "Green"]),
    "Paint the buoys",
  );
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [endedCardPicks],
  });
  try {
    const { page } = launched;
    const putAside = async (card: WithdrawnCard) => {
      await cardLeave(page).click();
      await expect.poll(async () => (await listed(page, card))?.minimized).toBe(true);
    };
    await showCard(page, TIDES.title);
    await expectCardSeen(page, TIDES.title);
    await clickInBody(radio(page, TIDES, "Coast guard"));
    await putAside(TIDES);
    await showCard(page, BUOYS.title);
    await expectCardSeen(page, BUOYS.title);
    await putAside(BUOYS);

    await withdraw(page, TIDES, BUOYS);
    await expect.poll(() => listed(page, BUOYS), { timeout: 30_000 }).toBeUndefined();
    await expect
      .poll(async () => {
        const card = await listed(page, TIDES);
        return { aside: card?.minimized, ended: card?.ended !== undefined };
      })
      .toEqual({ aside: true, ended: true });
    await expect(shownCard(page, TIDES.title)).toBeHidden();

    await page.evaluate((id) => window.infinitary.cards.show(id), TIDES.id);
    const expectKept = async () => {
      await expectEndedCard(page, TIDES.title);
      await expect(radio(page, TIDES, "Coast guard")).toBeChecked();
      await expect(unsentLine(page)).toHaveText(m.cardEndedUnsentPicks({ count: 1 }));
      await expect(sendAnswers(page)).toBeVisible();
    };
    await expectKept();

    // The minus alone does the same, and says so; only Close ends the card.
    await expect(cardLeave(page)).toHaveAccessibleName(m.cardLeaveAside());
    await cardLeave(page).click();
    await expect(shownCard(page, TIDES.title)).toBeHidden();
    await expect
      .poll(async () => {
        const card = await listed(page, TIDES);
        return { aside: card?.minimized, ended: card?.ended !== undefined };
      })
      .toEqual({ aside: true, ended: true });
    await page.evaluate((id) => window.infinitary.cards.show(id), TIDES.id);
    await expectKept();

    // Option-click on the minus puts every card aside: the ended one goes with its pick, not closed.
    await cardLeave(page).click({ modifiers: ["Alt"] });
    await expect(shownCard(page, TIDES.title)).toBeHidden();
    await expect.poll(async () => (await listed(page, TIDES))?.minimized).toBe(true);
    await page.evaluate((id) => window.infinitary.cards.show(id), TIDES.id);
    await expectKept();
  } finally {
    await launched.close();
  }
});

/** Entries made on a card their own reply put off are as unsent as any other. */
test("a card the captain's reply put off keeps the words typed on it afterwards until they are sent", async () => {
  test.setTimeout(120_000);
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [threadPutOff],
    userDataDir: scratchDir("infinitary-ended-card-put-off-"),
  });
  const { page } = launched;
  const { field, send } = cardReply(page);
  try {
    await promptInput(page).fill(`${PUT_OFF_PROMPT_MARKER} the report's export format`);
    await promptInput(page).press("Enter");
    await expect(shownCard(page, PUT_OFF_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    await expectCardSeen(page, PUT_OFF_CARD_TITLE);
    const savedWords = () =>
      page.evaluate(async () =>
        ((await window.infinitary.cards.drafts?.()) ?? []).map((draft) => draft.words),
      );
    await field.fill(PUT_OFF_CAPTAIN_LINE);
    // Saved first, so the window has heard a revision that the ended card's changes must pass.
    await expect.poll(savedWords).toEqual([PUT_OFF_CAPTAIN_LINE]);
    await send.click();
    await expectEndedCard(page, PUT_OFF_CARD_TITLE, { timeout: 30_000 });
    await expect(sendAnswers(page)).toHaveCount(0);

    await field.fill(BEFORE + WHILE);
    await expect(sendAnswers(page)).toBeVisible();
    // Another place takes the focus: a field drops what an older draft says only then.
    await focusOn(promptInput(page));
    await expect.poll(savedWords).toEqual([BEFORE + WHILE]);
    await expect(field).toHaveValue(BEFORE + WHILE);

    await page.reload();
    await showCard(page, PUT_OFF_CARD_TITLE);
    await expectEndedCard(page, PUT_OFF_CARD_TITLE);
    await expect(field).toHaveValue(BEFORE + WHILE);
    await sendAnswers(page).click();
    await expect(sendAnswers(page)).toHaveCount(0);
    await expect(field).toHaveValue("");
    const card = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (entry) => entry.title === PUT_OFF_CARD_TITLE,
    );
    const thread = await page.evaluate(
      (id) => window.infinitary.cards.thread(id),
      card?.id as string,
    );
    expect(
      thread.messages.filter((line) => line.who === "captain").map((line) => line.text),
    ).toEqual([PUT_OFF_CAPTAIN_LINE, BEFORE + WHILE]);
  } finally {
    await launched.close();
  }
});
