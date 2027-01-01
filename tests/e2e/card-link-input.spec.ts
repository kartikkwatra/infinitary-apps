import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { shareService, shareViewer } from "../helpers/shareViewer";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { cardReply, showCard, shownEntry, stageAtRest } from "./stack";
import { runFromSearch } from "./windowKeys";

// INF-14427's plan, part share-input: the captain's "author should be able to view other people's inputs in their
// infinitary app". A shared card counts the votes and notes from its link in its corner, beside each option and
// button with nothing picked; From the link lists every note as text, with Use in my reply and Remove; new input
// raises no card; it all stays after the link ends. The viewer is the page's own protocol over the stand-in; a real
// browser's vote and note are tests/share-page/author-input.spec.ts.

const TITLE = "How often the reading group meets";
const CARD_ID = "card-pace";
const HOSTILE = '<img src=x onerror="document.title=1"> Weekly is too much';
const NAME = "Ana";
const SECOND_NOTE = "Fiction first, please";
/** On screen a typed name sits in a direction isolate, so its not-checked mark stays beside it. */
const SHOWN_NAME = m.shareNameUnchecked({ name: `\u2068${NAME}\u2069` });

function seedCard(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: CARD_ID,
      author: "firstmate",
      meta: "first mate",
      priority: 30,
      title: TITLE,
      body:
        "<p>The group reads one book at a time.</p>" +
        "<fieldset><legend>How often?</legend>" +
        '<label><input type="radio" name="pace" value="monthly"> Once a month</label>' +
        '<label><input type="radio" name="pace" value="weekly"> Every week</label>' +
        "</fieldset>",
      status: "ready",
      createdAt: Date.now(),
      actions: [
        { id: "start", label: "Start monthly", variant: "primary", default: true },
        { id: "wait", label: "Ask again later", variant: "secondary" },
      ],
    });
  } finally {
    db.close();
  }
}

/** The corner count's words, as it shows them. */
const counted = (votes: number, notes: number) =>
  `${m.cardLinkVoteCount({ count: votes })}\u2003${m.cardLinkNoteCount({ count: notes })}`;
const count = (page: Page) => shownEntry(page).locator(`[data-card-link-input="${CARD_ID}"]`);
const view = (page: Page) => page.locator(`[data-link-input-panel="${CARD_ID}"]`);

test("a shared card shows what came in from its link, and From the link lists it as text", async () => {
  test.setTimeout(4 * 60_000);
  const service = await shareService();
  const userDataDir = scratchDir("infinitary-card-link-input-");
  seedCard(userDataDir);
  const { app, page, close } = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_SHARE_SERVICE_URL: service.address },
  });
  try {
    let url = "";
    await test.step("sharing the card shows no count until something comes in", async () => {
      await showCard(page, TITLE);
      await stageAtRest(page);
      await shownEntry(page)
        .locator("[data-card-share]")
        .getByRole("button", { name: m.cardShareMenu() })
        .click();
      await page.getByRole("menuitem", { name: m.cardShareOpen() }).click();
      const panel = page.locator("[data-share-panel]");
      await panel.locator("[data-share-create]").click();
      const link = panel.locator("[data-share-link-url]");
      await expect(link).toHaveText(/\/c\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
      url = (await link.textContent()) ?? "";
      await panel.getByRole("button", { name: m.cardShareClose(), exact: true }).click();
      await expect(count(page)).toHaveText(counted(0, 0));
    });

    const person = await shareViewer(service.address, url, NAME);
    const cardsBefore = await page.locator("[data-stage-entry]").count();
    await test.step("a vote and a note on the page show within two seconds, nothing picked", async () => {
      await person.vote({ kind: "one", name: "pace", value: "weekly" });
      await person.vote({ kind: "button", id: "wait" });
      await person.note(HOSTILE, "Every week");
      await expect(count(page)).toHaveText(counted(2, 1), { timeout: 2_000 });
      await expect(count(page)).toHaveAccessibleName(
        m.cardLinkInputOpen({ counts: counted(2, 1) }),
      );
      const body = cardBody(page, TITLE);
      await expect(body.locator("[data-inf-vote-count]")).toHaveText(["0", "1"]);
      await expect(body.locator("input:checked")).toHaveCount(0);
      await expect(
        shownEntry(page).locator('[data-link-button-votes="wait"] [aria-hidden="true"]'),
      ).toHaveText("1");
      await expect(shownEntry(page).locator('[data-link-button-votes="start"]')).toHaveCount(0);
      // New input raises no card.
      await expect(page.locator("[data-stage-entry]")).toHaveCount(cardsBefore);
    });

    await test.step("From the link lists the note as text with its place and its writer's unchecked name", async () => {
      await count(page).click();
      await expect(view(page)).toBeVisible();
      await expect(view(page)).toBeFocused();
      const note = view(page).locator("[data-link-note]");
      await expect(note).toHaveCount(1);
      await expect(note).toContainText(HOSTILE);
      await expect(note).toContainText(m.cardLinkNoteOnWords({ excerpt: "Every week" }));
      await expect(note).toContainText(SHOWN_NAME);
      await expect(note.locator("img")).toHaveCount(0);
      expect(await page.title()).not.toBe("1");
      await expect(view(page).locator('[data-link-question="pace"]')).toContainText("Every week");
      await expect(view(page).locator("[data-link-buttons]")).toContainText(SHOWN_NAME);
    });

    await test.step("Use in my reply puts the quote in the card's unsent reply and sends nothing", async () => {
      await view(page).getByRole("button", { name: m.cardLinkNoteUse() }).click();
      await expect(view(page)).toHaveCount(0);
      await expect(cardReply(page).field).toHaveValue(
        `${m.cardLinkNoteQuote({ who: m.shareNameUnchecked({ name: NAME }) })}\n> ${HOSTILE}`,
      );
      await expect(cardReply(page).field).toBeFocused();
      await expect(page.locator("[data-thread-message]")).toHaveCount(0);
      await cardReply(page).field.fill("");
    });

    await test.step("the command opens From the link, Escape closes it, and Remove deletes a note", async () => {
      await runFromSearch(app, page, "cards.link-input");
      await expect(view(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(view(page)).toHaveCount(0);
      await count(page).click();
      await view(page).getByRole("button", { name: m.cardLinkNoteRemove() }).click();
      await expect(view(page).locator("[data-link-note]")).toHaveCount(0);
      await expect(count(page)).toHaveText(counted(2, 0));
      await page.keyboard.press("Escape");
    });

    await test.step("after the link ends, what came in stays", async () => {
      await person.note(SECOND_NOTE);
      await expect(count(page)).toHaveText(counted(2, 1), { timeout: 2_000 });
      person.close();
      await shownEntry(page)
        .locator("[data-card-share]")
        .getByRole("button", { name: m.cardShareMenu() })
        .click();
      await page.getByRole("menuitem", { name: m.cardShareOpen() }).click();
      const panel = page.locator("[data-share-panel]");
      await panel.locator("[data-share-end]").click();
      await expect(panel.locator("[data-share-create]")).toBeVisible();
      await panel.getByRole("button", { name: m.cardShareClose(), exact: true }).click();
      await expect(count(page)).toHaveText(counted(2, 1));
      await count(page).click();
      await expect(view(page).locator("[data-link-note]")).toContainText(SECOND_NOTE);
      await page.keyboard.press("Escape");
    });
  } finally {
    await close();
    await service.close();
  }
});
