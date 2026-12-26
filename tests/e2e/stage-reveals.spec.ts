import { writeFileSync } from "node:fs";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { FM_THREAD_CARD_TITLE } from "./crewCards";
import { THREAD_PROSE_REPLY } from "./crewScripts";
import { cardBody, cardBodyElement, frameIn, warmBody, warmElement } from "./frames";
import { launchApp } from "./launch";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, hideRecord, nowFrame, pressRow, recordCard } from "./rails";
import {
  FM_THREAD_PROMPT_MARKER,
  FM_THREAD_PROSE_ANSWER,
  firstmateThread,
} from "./scenarios/firstmateThread";
import {
  REPLYING_NOTE,
  REPLYING_NOTE_BODY,
  REPLYING_QUESTION,
  replyingNote,
} from "./scenarios/replyingNote";
import {
  cardLeave,
  cardReply,
  closeQuestion,
  expectNoCard,
  expectUpdateSeen,
  noteDone,
  pagerAt,
  putAwayAndRestore,
  showCard,
  shownCard,
  shownCardFrame,
  shownEntry,
} from "./stack";

function seededCard(
  id: string,
  title: string,
  body: string,
  at: number,
  actions: Parameters<CardStore["upsert"]>[0]["actions"] = [],
) {
  return {
    id,
    author: "firstmate" as const,
    priority: 25,
    title,
    meta: "firstmate",
    body,
    actions,
    status: "ready" as const,
    createdAt: 1000 + at,
  };
}

async function launchWithCards(cards: ReturnType<typeof seededCard>[]) {
  const userDataDir = scratchDir("infinitary-next-card-");
  const db = openDatabase(userDataDir);
  const store = new CardStore(db);
  for (const card of cards) store.upsert(card);
  db.close();
  return launchApp({
    scenarios: [firstmateThread, replyingNote],
    userDataDir,
    withMockProvider: true,
  });
}

/** A new card behind the shown one: Firstmate's answer, unread until shown. */
async function receiveUnreadCard(page: Page): Promise<void> {
  const input = promptInput(page);
  await input.fill(ANSWER_PROMPT_MARKER);
  await input.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "1 note" })).toBeVisible({
    timeout: 30_000,
  });
}

const surface = (page: Page) => shownEntry(page);

const HARBOUR_NOTES = [
  "First harbour note",
  "Second harbour note",
  "Third harbour note",
  "Fourth harbour note",
] as const;
const READ_NOTE = "Already read harbour note";
const CLOSING_NOTE = "Close this harbour note";
const LAST_CARD = "The last card";
const READING_NOTE = "The harbour note you are reading";
const NEXT_PLAN = "The next harbour plan";
const BERTH_CARD = "Choose a berth";

test("under reduced motion a new reply arrives without moving, and stays after a reload", async () => {
  const app = await launchApp({ scenarios: [firstmateThread], withMockProvider: true });
  try {
    const { page } = app;
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Each Firstmate message's transform the moment it is inserted: a reveal
    // that moves would show its first, displaced frame here.
    await page.evaluate(() => {
      const seen = new WeakSet<Element>();
      const moved: string[] = [];
      (window as unknown as { moved: string[] }).moved = moved;
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('[data-thread-message="firstmate"]')) {
          if (seen.has(el)) continue;
          seen.add(el);
          moved.push(getComputedStyle(el).transform);
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const input = promptInput(page);
    await input.fill(FM_THREAD_PROMPT_MARKER);
    await input.press("Enter");
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible();
    await cardReply(page).field.fill(THREAD_PROSE_REPLY);
    await cardReply(page).send.click();
    const answer = page
      .locator('[data-thread-message="firstmate"]')
      .filter({ hasText: FM_THREAD_PROSE_ANSWER });
    await expect(answer).toBeVisible();
    await expect(answer).toHaveCSS("opacity", "1");
    const moved = await page.evaluate(() => (window as unknown as { moved: string[] }).moved);
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.filter((transform) => transform !== "none")).toEqual([]);
    // The reply is the card's history now: a reload still shows it.
    await page.reload();
    await expect(answer).toBeVisible();
  } finally {
    await app.close();
  }
});

// This case owns its entire stack; no earlier journey supplies a card or record.
// INF-3155, the captain: "when all the cards are already read, dismissing the
// current card should reveal the next one, not going back to the first".
test("with every card read, a close reveals the next card or at the last the one before it, and hiding a record the oldest card", async () => {
  const userDataDir = scratchDir("infinitary-reveal-first-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const records = ["harbour", "tides"].map((id) =>
    seedTask(tasks, { id, title: id, status: "queued", startPolicy: "on-request" }),
  );
  const cards = new CardStore(db);
  // Deliberately write out of age order: the real core must sort oldest first.
  for (const index of [3, 1, 2, 0] as const) {
    const title = HARBOUR_NOTES[index];
    cards.upsert({
      id: `harbour-note-${index}`,
      author: "firstmate",
      priority: 25,
      title,
      meta: "firstmate",
      body: "<p>The oldest harbour note should show after a dismissal.</p>",
      actions: [],
      status: "ready",
      createdAt: 1000 + index,
    });
  }
  db.close();
  const app = await launchApp({
    scenarios: [firstmateThread],
    userDataDir,
    withMockProvider: true,
  });
  try {
    const { page } = app;
    await expect(shownCard(page, HARBOUR_NOTES[0])).toBeVisible();
    // INF-1404: startup cards are unread until visited. This test owns the
    // no-unread fallback, so read the seeded stack before closing its middle.
    for (const [index, title] of HARBOUR_NOTES.entries()) {
      await showCard(page, title);
      await expectUpdateSeen(page, `harbour-note-${index}`);
    }
    await showCard(page, HARBOUR_NOTES[0]);
    await expandDock(page, "now");
    await nowFrame(page)
      .locator('[data-now-group-header="backlog"]')
      .evaluate((el) => (el as HTMLElement).click());
    for (const record of records) {
      await pressRow(page, record.key);
      await expect(recordCard(page)).toHaveAttribute("data-task-record", record.id);
    }
    await showCard(page, HARBOUR_NOTES[2]);
    await expect(surface(page)).toHaveCSS("opacity", "1");
    await page.screenshot({ path: test.info().outputPath("before-middle-dismiss.png") });
    await cardLeave(page).click();
    await expect(shownCard(page, HARBOUR_NOTES[3])).toBeVisible();
    await expect(pagerAt(page, 5, 5)).toBeVisible();
    await expect(surface(page)).toHaveCSS("opacity", "1");
    await expect(
      cardBody(page, HARBOUR_NOTES[3]).getByText(
        "The oldest harbour note should show after a dismissal.",
      ),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("after-middle-dismiss.png") });
    for (const _ of [0, 1, 2]) await page.getByRole("button", { name: "Previous card" }).click();
    await expect(recordCard(page)).toHaveAttribute("data-task-record", "harbour");
    await hideRecord(page).evaluate((el) => (el as HTMLElement).click());
    await expect(shownCard(page, HARBOUR_NOTES[0])).toBeVisible();
    await expect(pagerAt(page, 2, 4)).toBeVisible();
    await expect(surface(page)).toHaveCSS("opacity", "1");
    await page.screenshot({ path: test.info().outputPath("after-hide-record.png") });
    // The last card closes: the one before it comes up, not the first.
    await showCard(page, HARBOUR_NOTES[3]);
    await cardLeave(page).click();
    await expect(shownCard(page, HARBOUR_NOTES[1])).toBeVisible();
    await expect(pagerAt(page, 3, 3)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("after-last-dismiss.png") });
    await test.info().attach("remaining ordered cards", {
      body: JSON.stringify(await page.evaluate(() => window.infinitary.cards.list())),
      contentType: "application/json",
    });
  } finally {
    await app.close();
  }
});

// The captain's FI3-711 answers: the first unread card comes up next after a
// close; with none unread, INF-3155's next card does, or at the last card the
// one before it. INF-770 direction A: a reply
// never moves a card, so the unread one waits until the captain moves on.
test("closing a card brings up the first unread card, not the first card, and a reply keeps its card shown", async () => {
  const app = await launchWithCards([
    seededCard("seen-first", READ_NOTE, "<p>Read before.</p>", 0),
    seededCard("closing", CLOSING_NOTE, "<p>Closed next.</p>", 1),
    seededCard("replying", REPLYING_NOTE, REPLYING_NOTE_BODY, 2),
  ]);
  try {
    const { page } = app;
    const answers = async () =>
      (await page.evaluate(() => window.infinitary.cards.list()))
        .filter((card) => card.title === MOCK_ANSWER_TITLE)
        .map((card) => card.id);
    const unreadBadge = page.getByRole("status").filter({ hasText: "new" });
    // The later live arrival, not an unvisited startup card, owns unread here.
    await expect(shownCard(page, READ_NOTE)).toBeVisible();
    await expectUpdateSeen(page, "seen-first");
    await showCard(page, REPLYING_NOTE);
    await expectUpdateSeen(page, "replying");
    await showCard(page, CLOSING_NOTE);
    await expectUpdateSeen(page, "closing");
    await receiveUnreadCard(page);
    const [first = ""] = await answers();
    await test.step("a close skips the first card for the unread one", async () => {
      await cardLeave(page, shownEntry(page)).click();
      await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible();
      await expect(unreadBadge).toHaveCount(0);
    });
    let arrived = "";
    await test.step("a reply keeps its card shown, and the unread card waits behind it", async () => {
      await showCard(page, REPLYING_NOTE);
      const earlier = await answers();
      await receiveUnreadCard(page);
      arrived = (await answers()).find((id) => !earlier.includes(id)) ?? "";
      if (!arrived) throw new Error("No second answer arrived");
      await cardReply(page).field.fill(REPLYING_QUESTION);
      await cardReply(page).send.click();
      await expect(cardReply(page).row).toHaveAttribute("data-card-reply", "replying");
      await expect(shownCard(page, REPLYING_NOTE)).toBeVisible();
      // INF-2022: the final answer releases a new update even without a new body.
      // Count after that exact update was read, not a glimpse before the author answered.
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.infinitary.cards.list())).find(
              (card) => card.id === "replying",
            )?.awaiting ?? "answered",
          { timeout: 30_000 },
        )
        .toBe("answered");
      await expectUpdateSeen(page, "replying");
      await expect(page.getByRole("status").filter({ hasText: "1 note" })).toBeVisible();
      // The reply field keeps the focus for the next reply (FI3-722).
      await expect(cardReply(page).field).toBeFocused();
    });
    await test.step("once its author answered, a close brings up the unread card", async () => {
      await cardLeave(page, shownEntry(page)).click();
      await expect(cardReply(page).row).toHaveAttribute("data-card-reply", arrived);
      await expect(unreadBadge).toHaveCount(0);
    });
    await test.step("with nothing unread, closing the last card brings up the one before it", async () => {
      await cardLeave(page, shownEntry(page)).click();
      await expect(cardReply(page).row).toHaveAttribute("data-card-reply", first);
    });
  } finally {
    await app.close();
  }
});

// FI3-596: the card a reply is typed under keeps its body when its thread
// opens beside it - what the captain did in the body is still there.
test("after the last card closes, the stage empties and the next card arrives with its body showing", async () => {
  const app = await launchWithCards([
    seededCard("last", LAST_CARD, "<p>Nothing else is waiting.</p>", 0),
  ]);
  try {
    const { page } = app;
    await expect(shownCard(page, LAST_CARD)).toBeVisible();
    await noteDone(page, shownEntry(page)).click();
    // The closed card leaves the stack at once; its drawing may still be on
    // its way out, but no card is up.
    await expectNoCard(page, LAST_CARD);
    await expect(page.locator("[data-card-layer]")).toHaveCount(0);
    await expect(page.locator("[data-card-layer-leaving]")).toHaveCount(0);

    const input = promptInput(page);
    await input.fill(ANSWER_PROMPT_MARKER);
    await input.press("Enter");
    await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible({ timeout: 30_000 });
    const frame = cardBodyElement(page, MOCK_ANSWER_TITLE);
    await expect(frame).toHaveCSS("opacity", "1");
    await expect(cardBody(page, MOCK_ANSWER_TITLE).locator("body")).not.toHaveText("");
  } finally {
    await app.close();
  }
});

test("a reply under a lone card keeps its body as the captain left it", async () => {
  const body =
    '<p>Count the soundings.</p><button id="advance" type="button">Advance</button> <output id="count">0</output>' +
    "<details><summary>Reading details</summary><p>Keep this open while replying.</p></details>" +
    '<script>let n=0;document.getElementById("advance").onclick=()=>document.getElementById("count").textContent=String(++n);</script>';
  const app = await launchWithCards([seededCard("lone", "Sound the channel", body, 0)]);
  try {
    const { page } = app;
    const frame = cardBody(page, "Sound the channel");
    for (let i = 0; i < 3; i++)
      await frame.locator("#advance").evaluate((button) => (button as HTMLElement).click());
    await frame.locator("summary").evaluate((summary) => (summary as HTMLElement).click());
    await expect(frame.locator("#count")).toHaveText("3");
    const reply = cardReply(page).field;
    await reply.fill(THREAD_PROSE_REPLY);
    await reply.press("Enter");
    await expect(shownEntry(page).locator("[data-card-thread]")).toBeVisible();
    await expect(
      shownEntry(page)
        .locator('[data-thread-message="captain"]')
        .filter({ hasText: THREAD_PROSE_REPLY }),
    ).toBeVisible();
    await expect(frame.locator("#count")).toHaveText("3");
    await expect(frame.locator("details")).toHaveAttribute("open", "");
    await expect(reply).toHaveValue("");
  } finally {
    await app.close();
  }
});

for (const held of ["record", "past"] as const) {
  test(`Hide on a ${held} reuses the prepared first live card despite an unread arrival`, async () => {
    const userDataDir = scratchDir("infinitary-hide-successor-");
    const db = openDatabase(userDataDir);
    const tasks = new TaskService({ db, strict: true });
    const task = seedTask(tasks, {
      id: "harbour",
      title: "Plan the harbour",
      status: "queued",
      startPolicy: "on-request",
    });
    const cards = new CardStore(db);
    cards.upsert(seededCard("first", READ_NOTE, "<p>Return to this first live card.</p>", 0));
    cards.upsert(seededCard("past", "Earlier harbour plan", "<p>The earlier plan.</p>", 1));
    cards.resolve("past", "close");
    db.close();
    const app = await launchApp({
      scenarios: [firstmateThread],
      userDataDir,
      withMockProvider: true,
    });
    try {
      const { page } = app;
      await expect(shownCard(page, READ_NOTE)).toBeVisible();
      // INF-2306: only the later arrival is unread. Visibility alone can precede
      // the first card's foreground reading, so establish it before leaving.
      await shownCard(page, READ_NOTE).locator("[data-card-title]").click();
      await expectUpdateSeen(page, "first");
      if (held === "record") {
        await expandDock(page, "now");
        await nowFrame(page)
          .locator('[data-now-group-header="backlog"]')
          .evaluate((el) => (el as HTMLElement).click());
        await pressRow(page, task.key);
        await expect(recordCard(page)).toHaveAttribute("data-task-record", task.id);
      } else {
        await page.evaluate(() => window.infinitary.cards.showPast("past"));
        await expect(page.locator('[data-past-card="past"]')).toBeVisible();
      }
      await receiveUnreadCard(page);
      const warm = warmElement(page);
      await expect(warm).toHaveAttribute("title", `${READ_NOTE} body`);
      // A marker in the live document proves Hide promoted it without remounting.
      await warmBody(page)
        .locator("html")
        .evaluate((html) => {
          html.dataset.hidePrepared = "same-document";
        });
      await expect(shownEntry(page)).toHaveCSS("opacity", "1");
      if (process.env.FM_HIDE_EVIDENCE)
        await page
          .locator("[data-card-layer]")
          .screenshot({ path: `${process.env.FM_HIDE_EVIDENCE}/${held}-held.png` });
      const preparedTitle = await warm.getAttribute("title");
      await shownEntry(page).getByRole("button", { name: "Hide", exact: true }).click();
      await expect(shownCard(page, READ_NOTE)).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "1 note" })).toBeVisible();
      await expect(cardBody(page, READ_NOTE).locator("html")).toHaveAttribute(
        "data-hide-prepared",
        "same-document",
      );
      await expect(shownEntry(page)).toHaveCSS("opacity", "1");
      if (process.env.FM_HIDE_EVIDENCE)
        await page
          .locator("[data-card-layer]")
          .screenshot({ path: `${process.env.FM_HIDE_EVIDENCE}/${held}-destination.png` });
      if (process.env.FM_HIDE_EVIDENCE) {
        writeFileSync(
          `${process.env.FM_HIDE_EVIDENCE}/${held}.json`,
          JSON.stringify(
            {
              held,
              preparedTitle,
              shownTitle: await frameIn(shownEntry(page)).getAttribute("title"),
              documentMarker: await cardBody(page, READ_NOTE)
                .locator("html")
                .getAttribute("data-hide-prepared"),
              unread: await page.getByRole("status").filter({ hasText: "1 note" }).textContent(),
            },
            null,
            2,
          ),
        );
      }
      // Ordinary close still selects the unread answer, not the held entry.
      await cardLeave(page, shownEntry(page)).click();
      await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

// FI3-871: the next card is prepared even when its body has a script. Its
// page loads while the captain reads, and nothing of its own runs until it
// is shown - no timer, animation, timeline or sound - then it all starts on
// the same page.
/** The held probe's clock: it ticks this often, this many times, once its script runs. */
const PROBE_TICK_MS = 50;
const PROBE_TICKS = 4;

const HELD_PROBE = `<p>The next harbour plan, drawn by its own script.</p>
<output id="ticks">0</output>
<style>@keyframes harbour-in { from { opacity: 0 } to { opacity: 1 } } #fade { animation: harbour-in 1s linear forwards }</style>
<div id="fade">Fading in</div>
<svg id="timeline" viewBox="0 0 10 10" width="10"><rect width="10" height="10"><animate attributeName="x" from="0" to="10" dur="1s" fill="freeze"/></rect></svg>
<figure aria-label="Harbour figure"><svg viewBox="0 0 10 10" width="10"></svg><script>document.documentElement.dataset.figure = document.currentScript.closest("figure") ? "found" : "missing";</script></figure>
<script>
document.documentElement.dataset.started = "yes";
let n = 0;
const clock = setInterval(() => { document.getElementById("ticks").textContent = String(++n); if (n === ${PROBE_TICKS}) clearInterval(clock); }, ${PROBE_TICK_MS});
try { document.documentElement.dataset.audio = new AudioContext().state; } catch (error) { document.documentElement.dataset.audio = "unavailable"; }
document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.ready = "yes"; });
window.onload = () => { document.documentElement.dataset.loaded = "yes"; };
</script>`;

function pageState(frame: FrameLocator) {
  return frame.locator("html").evaluate((html) => {
    const fade = document.getElementById("fade")?.getAnimations()[0];
    const timeline = document.getElementById("timeline") as unknown as SVGSVGElement | null;
    const marks = html.dataset;
    return {
      preparedPage: marks.preparedPage,
      started: marks.started,
      figure: marks.figure,
      ready: marks.ready,
      loaded: marks.loaded,
      audio: marks.audio,
      ticks: document.getElementById("ticks")?.textContent,
      fade: fade ? { state: fade.playState, time: Number(fade.currentTime) } : null,
      timelinePaused: timeline?.animationsPaused() ?? null,
      timelineTime: timeline?.getCurrentTime() ?? null,
    };
  });
}

test("a scripted next card is prepared while you read and starts only once shown, on the same page", async () => {
  const app = await launchWithCards([
    seededCard("reading", READING_NOTE, "<p>Close me.</p>", 0),
    seededCard("next", NEXT_PLAN, HELD_PROBE, 1),
  ]);
  try {
    const { page } = app;
    await expect(shownCard(page, READING_NOTE)).toBeVisible();
    const prepared = warmElement(page);
    await expect(prepared).toHaveAttribute("title", `${NEXT_PLAN} body`);
    await expect(prepared).toHaveAttribute("data-frame-held", "", { timeout: 15_000 });
    const warm = warmBody(page);
    // A timer on the prepared page's own clock as long as the probe's ticks:
    // had its script run ahead, its clock, started first, would have ticked
    // every time before this timer ends.
    await warm
      .locator("html")
      .evaluate(
        (_html, ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        PROBE_TICK_MS * PROBE_TICKS,
      );
    const before = await pageState(warm);
    expect(before.started).toBeUndefined();
    expect(before.audio).toBeUndefined();
    expect(before.ticks).toBe("0");
    expect(before.fade).toEqual({ state: "paused", time: 0 });
    expect(before.timelinePaused).toBe(true);
    await warm.locator("html").evaluate((html) => {
      html.dataset.preparedPage = "same";
    });

    await cardLeave(page, shownEntry(page)).click();
    await expect(shownCard(page, NEXT_PLAN)).toBeVisible();
    await expect(shownEntry(page)).toHaveCSS("opacity", "1");
    const shown = shownCardFrame(page);
    await expect(shown.locator("#ticks")).toHaveText(String(PROBE_TICKS));
    const after = await pageState(shown);
    expect(after).toMatchObject({
      preparedPage: "same",
      started: "yes",
      figure: "found",
      ready: "yes",
      loaded: "yes",
      timelinePaused: false,
    });
    expect(after.audio).toBeDefined();
    expect(after.fade?.state).not.toBe("paused");
    expect(after.timelineTime).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

// FI3-871's first pitfall: a value a prepared body's own script fills in is
// what the body shows, never a change the captain made, so closing it does
// not ask about discarding one.
test("a prepared scripted card keeps its initialized settings when put away without asking", async () => {
  const preview = `<p>Choose the berth for the night.</p>
<fieldset><legend>Which berth?</legend>
<label><input type="radio" name="berth" value="north"> North</label>
<label><input type="radio" name="berth" value="south"> South</label></fieldset>
<input type="hidden" name="settings" value="">
<script>document.querySelector('[name="settings"]').value = JSON.stringify({ depth: 4 });</script>`;
  const app = await launchWithCards([
    seededCard("reading", READING_NOTE, "<p>Close me.</p>", 0),
    seededCard("berth", BERTH_CARD, preview, 1, [{ id: "keep", label: "Keep it", default: true }]),
  ]);
  try {
    const { page } = app;
    await expect(warmElement(page)).toHaveAttribute("data-frame-held", "", { timeout: 15_000 });
    await cardLeave(page, shownEntry(page)).click();
    await expect(shownCard(page, BERTH_CARD)).toBeVisible();
    await expect(shownCardFrame(page).locator('[name="settings"]')).toHaveValue('{"depth":4}');
    await putAwayAndRestore(page, BERTH_CARD);
    await expect(shownCardFrame(page).locator('[name="settings"]')).toHaveValue('{"depth":4}');
    await expect(closeQuestion(page)).toHaveCount(0);
  } finally {
    await app.close();
  }
});
