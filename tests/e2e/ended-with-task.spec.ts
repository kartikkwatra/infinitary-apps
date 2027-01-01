import { expect, test } from "@playwright/test";
import { taskClosedLineOf, taskEndedLineOf } from "../../src/shared/endedCard";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskDetail } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { heroShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  ENDED_TASK_CARD_TITLE,
  ENDED_TASK_CHOICE,
  ENDED_TASK_MOVED,
  ENDED_TASK_NOTE_TITLE,
  ENDED_TASK_PICK,
  ENDED_TASK_PROMPT,
  ENDED_TASK_SENTENCE,
  endedWithTask,
  endedWithTaskNote,
  endedWithTaskPicks,
} from "./scenarios/endedWithTask";
import {
  cardReply,
  clickInBody,
  closeEndedCard,
  endedLine,
  expectCardSeen,
  expectEndedCard,
  sendAnswers,
  showCard,
  shownCard,
  shownEntry,
  unsentLine,
} from "./stack";

/**
 * A task that ends before the captain answers its question leaves the card
 * in front of them, marked ended, until they close it. The intent is an
 * outside report: a task closed while its card still held the button for an
 * action the person had asked for, and the card and the action vanished with
 * nothing said. The captain's pick on its plan: "The card stays, marked
 * ended, until you close it". The real first mate turn, crewmate session,
 * close and window run; the stand-in supplies only the two models' words.
 */
test("a question whose task closes unanswered stays on the stage, says what ended it and that nothing was done, and leaves with one Close", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [endedWithTask],
    userDataDir: scratchDir("infinitary-ended-with-task-"),
  });
  const { app, page } = launched;
  const evidence = (name: string) => test.info().outputPath("evidence", name);
  try {
    await promptInput(page).fill(`${ENDED_TASK_PROMPT} the harbour charts`);
    await promptInput(page).press("Enter");
    await expect(shownCard(page, ENDED_TASK_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    await expectCardSeen(page, ENDED_TASK_CARD_TITLE);
    const list = () => page.evaluate(() => window.infinitary.cards.list());
    const card = (await list()).find((entry) => entry.title === ENDED_TASK_CARD_TITLE);
    if (!card?.taskId) throw new Error("the question never reached the stack");
    const taskId = card.taskId;
    const detail = (): Promise<TaskDetail> =>
      page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
    await expect.poll(detail, { timeout: 30_000 }).toMatchObject({ activity: "idle" });
    await windowShot(page, evidence("question-open.png"));

    await promptInput(page).fill(ENDED_TASK_MOVED);
    await promptInput(page).press("Enter");
    await expect
      .poll(detail, { timeout: 30_000 })
      .toMatchObject({ status: "dropped", closedReason: "discarded" });
    const { key } = await detail();
    // What the stage shows once the task closed, whichever way the next check goes.
    await windowShot(page, evidence("task-closed.png"));

    await expectEndedCard(page, ENDED_TASK_CARD_TITLE);
    await expect(endedLine(page)).toContainText(
      taskEndedLineOf(key, { kind: "dropped" }, ENDED_TASK_SENTENCE).line,
    );
    await expect(shownEntry(page).getByRole("button", { name: ENDED_TASK_CHOICE })).toHaveCount(0);
    // One ending, one card: no closing note went up beside it.
    expect((await list()).filter((entry) => entry.taskId === taskId).map((up) => up.id)).toEqual([
      card.id,
    ]);
    await heroShot(app, page, {
      region: shownEntry(page),
      name: "ended-with-task",
      dir: test.info().outputPath("evidence"),
    });

    await closeEndedCard(page, ENDED_TASK_CARD_TITLE);
    expect((await list()).filter((entry) => entry.taskId === taskId)).toEqual([]);
  } finally {
    await launched.close();
  }
});

/**
 * What the captain entered on a card lasts until they send it or close the
 * card, however the card ended (docs/card-authoring.md, "What you left on a
 * card that ended"): here its task's close ends it, which no withdrawal
 * covers.
 */
test("a question whose task closes keeps the captain's unsent pick, and sends it as one reply", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [endedWithTaskPicks],
    userDataDir: scratchDir("infinitary-ended-with-task-picks-"),
  });
  const { page } = launched;
  try {
    await promptInput(page).fill(`${ENDED_TASK_PROMPT} the harbour charts`);
    await promptInput(page).press("Enter");
    await expect(shownCard(page, ENDED_TASK_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    await expectCardSeen(page, ENDED_TASK_CARD_TITLE);
    const pick = cardBody(page, ENDED_TASK_CARD_TITLE).getByRole("radio", {
      name: ENDED_TASK_PICK,
      exact: true,
    });
    await clickInBody(pick);

    await promptInput(page).fill(ENDED_TASK_MOVED);
    await promptInput(page).press("Enter");
    await expectEndedCard(page, ENDED_TASK_CARD_TITLE, { timeout: 30_000 });
    await expect(pick).toBeChecked();
    await expect(unsentLine(page)).toHaveText(m.cardEndedUnsentPicks({ count: 1 }));
    await windowShot(page, test.info().outputPath("evidence", "task-closed-with-pick.png"));

    await sendAnswers(page).click();
    await expect(sendAnswers(page)).toHaveCount(0);
    const replies = await page.evaluate(async (title) => {
      const card = (await window.infinitary.cards.list()).find((entry) => entry.title === title);
      return card
        ? (await window.infinitary.cards.thread(card.id)).messages.filter(
            (message) => message.who === "captain",
          )
        : [];
    }, ENDED_TASK_CARD_TITLE);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.answers).toEqual([
      expect.objectContaining({ name: "charts", values: ["harbor"] }),
    ]);
    await closeEndedCard(page, ENDED_TASK_CARD_TITLE);
  } finally {
    await launched.close();
  }
});

/**
 * The same rule on a card that asked nothing: the captain's pick, "Keep any
 * crew card that holds something unsent".
 */
test("a crewmate's note whose task closes keeps the words typed on it, says its task closed, and sends them", async () => {
  const words = "Add the survey dates to the index too";
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [endedWithTaskNote],
    userDataDir: scratchDir("infinitary-ended-with-task-note-"),
  });
  const { page } = launched;
  try {
    await promptInput(page).fill(`${ENDED_TASK_PROMPT} the harbour charts`);
    await promptInput(page).press("Enter");
    await expect(shownCard(page, ENDED_TASK_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    await showCard(page, ENDED_TASK_NOTE_TITLE);
    await expectCardSeen(page, ENDED_TASK_NOTE_TITLE);
    await cardReply(page).field.fill(words);
    // The close keeps what the first mate's computer holds, and a window saves only once typing pauses.
    await expect
      .poll(() =>
        page.evaluate(async () =>
          ((await window.infinitary.cards.drafts?.()) ?? []).map((draft) => draft.words),
        ),
      )
      .toContain(words);

    await promptInput(page).fill(ENDED_TASK_MOVED);
    await promptInput(page).press("Enter");
    await expectEndedCard(page, ENDED_TASK_NOTE_TITLE, { timeout: 30_000 });
    const key = await page.evaluate(async (title) => {
      const card = (await window.infinitary.cards.list()).find((entry) => entry.title === title);
      return card?.taskId ? (await window.infinitary.tasks.detail(card.taskId))?.key : undefined;
    }, ENDED_TASK_NOTE_TITLE);
    await expect(endedLine(page)).toContainText(
      taskClosedLineOf(key ?? "no key", ENDED_TASK_SENTENCE).line,
    );
    await expect(cardReply(page).field).toHaveValue(words);
    await expect(sendAnswers(page)).toBeEnabled();
    await windowShot(page, test.info().outputPath("evidence", "note-closed-with-words.png"));

    await sendAnswers(page).click();
    await expect(sendAnswers(page)).toHaveCount(0);
    const replies = await page.evaluate(async (title) => {
      const card = (await window.infinitary.cards.list()).find((entry) => entry.title === title);
      return card
        ? (await window.infinitary.cards.thread(card.id)).messages.flatMap((message) =>
            message.who === "captain" ? [message.text] : [],
          )
        : [];
    }, ENDED_TASK_NOTE_TITLE);
    expect(replies).toEqual([words]);
    await closeEndedCard(page, ENDED_TASK_NOTE_TITLE);
  } finally {
    await launched.close();
  }
});
