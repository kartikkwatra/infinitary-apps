import { expect, type Page, test } from "@playwright/test";
import { CardChoiceUnavailableError } from "../../src/core/orchestrator/cardActions";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import type { LaunchedApp } from "./launch";
import { measured, PERF_TAG } from "./perf";
import {
  cardLeave,
  cardReply,
  cardThread,
  clickInBody,
  noteDone,
  pagerAt,
  SHOWN_ENTRY,
  showCard,
  shownCard,
} from "./stack";
import { HOME_NAME, inReach, type LinkSpeed, timesBack, twoComputers } from "./twoComputers";
import { pressKey, pressWindowKey } from "./windowKeys";

/**
 * Card presses show at once (primitives/predicted-changes.md). The captain's
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. like clicking to put
 * aside a card, or click got it to dismiss a card, or click merge."
 *
 * Two apps on this Mac, each with its own data, as two of the captain's Macs;
 * the second controls the first mate on the first through a link this journey
 * holds and cuts. A press is made while the link carries nothing, so
 * what the window then shows can only be its own drawing.
 *
 * Promised result: a pressed card is gone, a reply is in its thread, with
 * nothing yet at the first mate's computer; once the link moves both windows
 * agree and each press was made once; a press refused or never made brings its
 * card back with the words. Data: first mate cards and a closed task's card.
 * Completion signal: the stage's shown card and the first mate's own card
 * list. Platform prerequisites: none beyond a desktop. Shared resources: none.
 */

const DECISION = "Choose the survey's first harbour";
const NOTE = "The tide tables are in";
const MERGE = "Merge the harbour charts";
const CLOSED = "Close the winter survey";
const GO = "Use this harbour";
const PRESSED = "Merge it";
const ENDED = "Close the survey";
const ASKED = "Is the north basin free?";
const WORDS = "Start with the north basin";

const IN_BODY = "Close it from here";
/** Says the refusal itself, and counts its presses in a variable only this document holds. */
const TELLING_BODY = `<p>The survey boat leaves on the morning tide.</p>
  <button id="press">${IN_BODY}</button><p id="said"></p>
  <script>
    var pressed = 0;
    document.getElementById("press").onclick = function () {
      pressed += 1;
      inf.action("go").catch(function (error) {
        document.getElementById("said").textContent = pressed + ": " + error.message;
      });
    };
  </script>`;

type Seed = { id: string; title: string; button?: string; taskId?: string; body?: string };

const CARDS: Seed[] = [
  { id: "decision", title: DECISION, button: GO },
  { id: "merge", title: MERGE, button: PRESSED },
  { id: "note", title: NOTE },
];

function seed(dir: string, cards: readonly Seed[]): void {
  const db = openDatabase(dir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const store = new CardStore(db);
    cards.forEach((card, index) => {
      if (card.taskId) {
        seedTask(tasks, { id: card.taskId, title: "Winter survey", status: "completed" });
        tasks.close(card.taskId, { status: "done", reason: "finished", actor: "host" });
      }
      store.upsert({
        id: card.id,
        author: "firstmate",
        meta: "firstmate",
        title: card.title,
        ...(card.taskId ? { taskId: card.taskId } : {}),
        priority: 20,
        status: "ready",
        createdAt: Date.now() + index,
        body: card.body ?? "<p>The survey boat leaves on the morning tide.</p>",
        actions: card.button ? [{ id: "go", label: card.button, default: true }] : [],
      });
    });
  } finally {
    db.close();
  }
}

/** The first mate's own cards, asked on its computer: `aside`, `open`, or absent. */
const atHome = (home: LaunchedApp): Promise<Record<string, "open" | "aside">> =>
  home.page.evaluate(async () =>
    Object.fromEntries(
      (await window.infinitary.cards.list()).map((card) => [
        card.id,
        card.minimized ? ("aside" as const) : ("open" as const),
      ]),
    ),
  );

/** The three seeded cards stand on the stage in the order they came. */
async function expectOrder(page: Page): Promise<void> {
  for (const [index, { title }] of CARDS.entries()) {
    await showCard(page, title);
    await expect(pagerAt(page, index + 1, CARDS.length)).toBeVisible();
  }
}

const button = (page: Page, title: string, name: string) =>
  shownCard(page, title).getByRole("button", { name, exact: true });

async function twoWithCards(cards: readonly Seed[], link?: LinkSpeed) {
  const userDataDir = scratchDir("infinitary-card-presses-");
  seed(userDataDir, cards);
  return twoComputers(userDataDir, link);
}

test("a card press is drawn before the link carries it, and is made once", async () => {
  test.setTimeout(180_000);
  const { home, view, page, link, close } = await twoWithCards(CARDS);
  try {
    await test.step("one key puts every card aside, and pressed again before the answer brings each back in order", async () => {
      const every = () => pressWindowKey(view.app, "m", ["meta", "alt", "shift"]);
      await expectOrder(page);
      link.hold("to the home");
      await every();
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      await every();
      await expectOrder(page);
      await every();
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      expect(await atHome(home)).toEqual({ decision: "open", merge: "open", note: "open" });
      link.release();
      await expect
        .poll(() => atHome(home))
        .toEqual({ decision: "aside", merge: "aside", note: "aside" });
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      link.hold("to the home");
      await every();
      await expectOrder(page);
      expect(await atHome(home)).toEqual({ decision: "aside", merge: "aside", note: "aside" });
      link.release();
      await expect
        .poll(() => atHome(home))
        .toEqual({ decision: "open", merge: "open", note: "open" });
      await expectOrder(page);
    });

    await test.step("the minus, a button and Got it each take their card away with nothing sent yet", async () => {
      await showCard(page, DECISION);
      link.hold("to the home");
      await cardLeave(page).click();
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await showCard(page, MERGE);
      await pressKey(button(page, MERGE, PRESSED), "Enter");
      await expect(shownCard(page, MERGE)).toHaveCount(0);
      await expect(shownCard(page, NOTE)).toBeVisible();
      await noteDone(page).click();
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      expect(await atHome(home)).toEqual({ decision: "open", merge: "open", note: "open" });
    });

    await test.step("once the link moves, the first mate has each press and the window stays as drawn", async () => {
      link.release();
      await expect.poll(() => atHome(home)).toEqual({ decision: "aside" });
      await expect
        .poll(() => page.evaluate(async () => (await window.infinitary.cards.list()).length))
        .toBe(1);
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
    });

    await test.step("a card put aside comes back at the key, still aside at the first mate's computer", async () => {
      link.hold("to the home");
      await pressWindowKey(view.app, "m", ["meta", "alt", "shift"]);
      await expect(shownCard(page, DECISION)).toBeVisible();
      expect(await atHome(home)).toEqual({ decision: "aside" });
      link.release();
      await expect.poll(() => atHome(home)).toEqual({ decision: "open" });
    });

    await test.step("a reply joins its thread marked Sending until the first mate has it", async () => {
      const reply = cardReply(page);
      // The first reply opens the thread; what it reads is the window's to draw from then on.
      await reply.field.fill(ASKED);
      await reply.send.click();
      const thread = cardThread(page, "decision");
      await expect(thread).toContainText(ASKED);
      await expect(thread.locator("[data-thread-sending]")).toHaveCount(0);
      link.hold("to the home");
      await cardReply(page).field.fill(WORDS);
      await cardReply(page).send.click();
      await expect(thread).toContainText(WORDS);
      await expect(thread.locator("[data-thread-sending]")).toHaveText(
        m.phoneCommonSendingEllipsis(),
      );
      await expect(cardReply(page).field).toHaveValue("");
      link.release();
      await expect(thread.locator("[data-thread-sending]")).toHaveCount(0);
      await expect(
        thread.locator('[data-thread-message="captain"]').filter({ hasText: WORDS }),
      ).toHaveCount(1);
    });
  } finally {
    await close();
  }
});

test("a press that was not made brings its card back with the words, and none is made twice", async () => {
  test.setTimeout(180_000);
  const two = await twoWithCards([
    ...CARDS,
    { id: "closed", title: CLOSED, button: ENDED, taskId: "winter-survey", body: TELLING_BODY },
  ]);
  const { home, page, link, close } = two;
  try {
    await test.step("a refusal returns the card with the first mate's words, and what was typed in it", async () => {
      await showCard(page, CLOSED);
      await cardReply(page).field.fill(WORDS);
      link.hold("to the home");
      await button(page, CLOSED, ENDED).click();
      await expect(shownCard(page, CLOSED)).toHaveCount(0);
      link.release();
      await expect(shownCard(page, CLOSED)).toBeVisible();
      await expect(shownCard(page, CLOSED)).toContainText(
        new CardChoiceUnavailableError("task-closed").message,
      );
      await expect(cardReply(page).field).toHaveValue(WORDS);
    });

    await test.step("a refusal that comes after the card has left reaches the body that asked, twice", async () => {
      const body = cardBody(page, CLOSED);
      for (const press of [1, 2]) {
        link.hold("to the home");
        await clickInBody(body.getByRole("button", { name: IN_BODY, exact: true }));
        await expect(shownCard(page, CLOSED)).toHaveCount(0);
        await expect(page.locator('[data-stage-entry="outgoing"]')).toHaveCount(0);
        link.release();
        await expect(shownCard(page, CLOSED)).toBeVisible();
        // The count goes on, so the same document came back and not one built anew.
        await expect(body.locator("#said")).toHaveText(
          `${press}: ${new CardChoiceUnavailableError("task-closed").message}`,
        );
      }
    });

    await test.step("a press whose answer was lost stays drawn, and the first mate has it once", async () => {
      await showCard(page, DECISION);
      link.hold("from the home");
      await cardLeave(page).click();
      await expect.poll(async () => (await atHome(home)).decision).toBe("aside");
      const back = await timesBack(page);
      link.cut();
      link.release();
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await expect.poll(() => timesBack(page), { timeout: 30_000 }).toBeGreaterThan(back);
      await inReach(page);
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await expect(page.getByText(m.phoneJoinUnconfirmed())).toHaveCount(0);
      expect((await atHome(home)).decision).toBe("aside");
    });

    await test.step("a press the drop took before it arrived brings the card back, and is not sent later", async () => {
      await showCard(page, MERGE);
      link.hold("to the home");
      await button(page, MERGE, PRESSED).click();
      await expect(shownCard(page, MERGE)).toHaveCount(0);
      link.cut();
      link.release();
      await expect(shownCard(page, MERGE)).toBeVisible({ timeout: 30_000 });
      await expect(shownCard(page, MERGE)).toContainText(m.phoneJoinUnconfirmed());
      expect((await atHome(home)).merge).toBe("open");
    });

    await test.step("out of reach, a press is refused where it is made and nothing lands afterwards", async () => {
      await showCard(page, NOTE);
      await two.without(async () => {
        await expect(page.locator("[data-remote-control]")).toHaveAttribute(
          "data-freshness",
          "out-of-reach",
        );
        await cardLeave(page).click();
        await expect(shownCard(page, NOTE)).toBeVisible();
        await expect(shownCard(page, NOTE)).toContainText(HOME_NAME);
      });
      await inReach(page);
      await expect(shownCard(page, NOTE)).toBeVisible();
      expect((await atHome(two.home)).note).toBe("open");
    });
  } finally {
    await close();
  }
});

/**
 * INF-10343 read 1,335 ms from a press to its card leaving on a link of 190 ms
 * and 2% loss; the approved plan asks for 100 ms, by mouse and by keyboard.
 */
const PRESS_BUDGET_MS = 100;
const ROUNDS = 3;
const PRESSES = 9;
const legTitle = (index: number) => `Leg ${index + 1} of the survey`;

/** Ms from the page hearing the press to the frame that no longer shows the card. */
async function leavesAfter(page: Page, title: string, press: () => Promise<void>): Promise<number> {
  const left = await page.evaluateHandle(
    ({ shown, title }) => {
      const drawn = () =>
        document.querySelector(`${shown} section[aria-label=${JSON.stringify(title)}]`) !== null;
      if (!drawn()) throw new Error(`${title} is not the shown card`);
      return {
        after: new Promise<number>((resolve) => {
          const heard = (event: Event) => {
            for (const kind of ["click", "keydown"]) removeEventListener(kind, heard, true);
            const look = () =>
              drawn() ? requestAnimationFrame(look) : resolve(performance.now() - event.timeStamp);
            requestAnimationFrame(look);
          };
          for (const kind of ["click", "keydown"]) addEventListener(kind, heard, true);
        }),
      };
    },
    { shown: SHOWN_ENTRY, title },
  );
  await press();
  return left.evaluate(({ after }) => after);
}

test("a pressed card leaves within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(180_000);
  const { home, page, close } = await twoWithCards(
    Array.from({ length: ROUNDS * PRESSES }, (_, index) => ({
      id: `leg-${index + 1}`,
      title: legTitle(index),
      ...(index % PRESSES < 5 ? { button: GO } : {}),
    })),
    { roundTripMs: 190, loss: 0.02 },
  );
  try {
    const own = home.page;
    const times: number[] = [];
    const aside: Record<string, "aside"> = {};
    for (let round = 0; round < ROUNDS; round++) {
      const presses: { press: (title: string) => Promise<void>; on?: Page; aside?: true }[] = [
        { press: () => cardLeave(page).click(), aside: true },
        { press: () => pressKey(cardLeave(page), "Enter"), aside: true },
        { press: (title) => button(page, title, GO).click() },
        { press: (title) => pressKey(button(page, title, GO), "Enter") },
        // The first mate's own window takes the same path.
        { press: (title) => button(own, title, GO).click(), on: own },
        { press: () => noteDone(page).click() },
        { press: () => pressKey(noteDone(page), "Enter") },
        { press: () => cardLeave(own).click(), on: own, aside: true },
        { press: () => pressKey(noteDone(own), "Enter"), on: own },
      ];
      expect(presses).toHaveLength(PRESSES);
      for (const [at, { press, on = page, aside: leaves }] of presses.entries()) {
        const index = round * PRESSES + at;
        const title = legTitle(index);
        await showCard(on, title);
        const ms = await leavesAfter(on, title, () => press(title));
        times.push(ms);
        if (leaves) aside[`leg-${index + 1}`] = "aside";
        test.info().annotations.push({ type: title, description: `${ms.toFixed(1)} ms` });
      }
    }
    measured("card press to card gone at 190 ms and 2% loss", times, PRESS_BUDGET_MS);
    // Fast, and done: the first mate has every press, and the cards put aside are the only ones left.
    await expect.poll(() => atHome(home), { timeout: 30_000 }).toEqual(aside);
  } finally {
    await close();
  }
});
