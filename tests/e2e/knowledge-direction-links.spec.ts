import { join } from "node:path";
import { expect, type FrameLocator, type Locator, type Page, test } from "@playwright/test";
import { KnowledgeService } from "../../src/core/knowledge/knowledgeService";
import { directionRevisionMark, pendingMergeLine } from "../../src/core/orchestrator/settleWords";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { said, saidMark } from "../../src/shared/i18n/said";
import { scratchDir } from "../helpers/scratchDirs";
import { bodyIn, cardBodyElement } from "./frames";
import {
  browser,
  browserCard,
  browsersOnStage,
  inspector,
  linkedReferences,
  reference,
  tab,
} from "./knowledgeBrowser";
import { HARBOR, seedKnowledge } from "./knowledgeSeed";
import { launchApp } from "./launch";
import { expectClearOf, resizeWindow } from "./layout";
import { atRest } from "./rails";
import { readKnowledgeData } from "./savedData";
import {
  cardSurface,
  clickInBody,
  SHOWN_ENTRY,
  showCard,
  shownCard,
  shownCardFrame,
} from "./stack";
import { focusOn, pressKey } from "./windowKeys";

/**
 * A standing direction a card names is a link (docs/knowledge.md,
 * "Directions a card names"; the captain: "unify them to just render the
 * direction as a link - hover would show the full content as a 'tooltip'
 * kind of UI. click will open the knowledge panel and see the direction.
 * this way we never need to render the full content as text"), in a
 * development build over directions kept through the real owner: the host's
 * two merge lines read alike and quote nothing, resting shows the words the
 * line went by, a click and Enter open the direction in Knowledge, an id
 * nothing answers to stays text, and a card's own script reaches no
 * direction its body does not name.
 */

const MERGES = {
  id: "merge-low-risk",
  first: "Merge a change of mine by itself once its checks pass.",
  text: "Merge a change of mine by itself once its checks pass and its risk is low.\n1. Ask me about a release.\n2. Ask me about anything other people see.",
};
const ASKS = {
  id: "ask-about-data",
  text: "Ask me before merging a change to what the app stores.",
};
const RETIRED = { id: "weekly-digest", text: "Send me a digest every Friday." };
const LONG = {
  id: "writing-rules",
  text: Array.from(
    { length: 50 },
    (_, n) => `${n + 1}. Name the thing a reader sees before the part that draws it.`,
  ).join("\n"),
};
/** A direction no card names, which the forging card's script knows. */
const UNNAMED = { id: "never-named", text: "A direction this card does not name." };

const OLD = "The harbor map loads faster";
const NOTE = "The meter reads on time";
const ASK = "Keep the tide log for a year";
const WORDS = "What the harbor work follows";
const FORGER = "A card that reaches further";

const cited = ({ id }: { id: string }) => `d:${id}`;

function seedDirections(userDataDir: string): void {
  const knowledge = new KnowledgeService({
    dir: join(userDataDir, "knowledge"),
    projects: {
      list: () => [{ ...HARBOR, path: userDataDir }],
      get: (id) => (id === HARBOR.id ? { ...HARBOR, path: userDataDir } : undefined),
    },
  });
  const heard = { from: "turn" as const };
  try {
    const add = (id: string, scope: string, text: string) =>
      knowledge.directions.change({
        op: "add",
        id,
        scope,
        text,
        reason: "The captain asked for it.",
        heard,
      });
    add(MERGES.id, "everywhere", MERGES.first);
    knowledge.directions.change({
      op: "revise",
      id: MERGES.id,
      text: MERGES.text,
      reason: "The captain set the limits.",
      heard,
    });
    add(ASKS.id, HARBOR.id, ASKS.text);
    add(RETIRED.id, "everywhere", RETIRED.text);
    knowledge.directions.change({ op: "retire", id: RETIRED.id, reason: "It no longer holds." });
    add(LONG.id, "everywhere", LONG.text);
    add(UNNAMED.id, "everywhere", UNNAMED.text);
  } finally {
    knowledge.close();
  }
}

/** A merge line's words as a card saved them while the line still quoted the direction. */
function savedQuote(): string {
  const fact = { m: "mergeDirectionSource", a: { id: cited(MERGES), words: MERGES.first } };
  const attribute = JSON.stringify(fact).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<span class="inf-muted" data-inf-said="${attribute}">Under your direction ${cited(MERGES)}: “${MERGES.first}”</span>`;
}

function seedCards(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    const card = (id: string, title: string, body: string) =>
      cards.upsert({
        id,
        author: "firstmate",
        priority: 30,
        title,
        meta: "firstmate",
        body,
        actions: [],
        status: "ready",
        createdAt: Date.now(),
      });
    card(
      "card-old",
      OLD,
      `<p class="inf-panel" data-merge-line>${savedQuote()}</p><p>The harbor map loads twice as fast.</p>`,
    );
    card(
      "card-note",
      NOTE,
      `${pendingMergeLine("task", { id: MERGES.id, revision: 1 })}<p>The meter follows ${cited(MERGES)} from now on.</p>`,
    );
    card(
      "card-ask",
      ASK,
      `<p>The tide log keeps a year of readings.</p>${saidMark(said("mergeDirectionAsk", { id: cited(ASKS) }), "p", `class="inf-muted"${directionRevisionMark(1)}`)}`,
    );
    card(
      "card-words",
      WORDS,
      `<p>${cited(RETIRED)} no longer holds, and ${cited(LONG)} is long.</p>` +
        `<p id="plain">d:nothing-kept names nothing, id:${ASKS.id} is another word.</p>` +
        `<p><button type="button">${cited(ASKS)}</button></p>`,
    );
    card("card-forger", FORGER, `<p>${cited(ASKS)} is the one direction here.</p>`);
  } finally {
    db.close();
  }
}

/** The summary beside a direction's id, in the window. */
const summary = (page: Page) => page.locator("[data-direction-summary]");
const summaryWords = (page: Page) => summary(page).locator("[data-direction-words]");
const summaryFacts = (page: Page) => summary(page).locator("[data-direction-facts]");

const pastCard = (page: Page) => page.locator('[data-past-card="card-ask"]');

/** Puts the answered merge card up again as a past card, and answers its body. */
async function showPast(page: Page): Promise<FrameLocator> {
  await page.evaluate(() => window.infinitary.cards.showPast("card-ask"));
  await expect(pastCard(page)).toBeVisible();
  return bodyIn(pastCard(page));
}

/** The facts an Everywhere instruction's summary leads with, in the app's own words. */
const facts = (revision: number, ...more: string[]) =>
  [
    m.cardDirectionEverywhere(),
    m.cardDirectionInstruction(),
    m.cardDirectionRevision({ revision: String(revision) }),
    ...more,
  ].join("\u2003");

/** Rests the pointer on an id, as the bridge hears it arrive in the frame (`restOnFramedKey`). */
async function restOn(page: Page, link: Locator): Promise<void> {
  await link.scrollIntoViewIfNeeded();
  await atRest(page, link);
  await link.dispatchEvent("pointerover");
}

/** Posts an `entry` message as the card's own page could, naming a direction. */
async function forge(body: FrameLocator, document: string, id: string, gesture: string) {
  await body.locator("body").evaluate((_, message) => parent.postMessage(message, "*"), {
    fm: 2,
    type: "entry",
    document,
    id,
    gesture,
    ...(gesture === "rest" ? { box: { top: 10, right: 120, bottom: 28, left: 12 } } : {}),
  });
}

/** Notes the direction each summary the window draws from now on is of, so one that came and went still counts. */
async function summariesShown(page: Page): Promise<{ ids: () => Promise<string[]> }> {
  const seen = await page.evaluateHandle(() => {
    const ids = new Set<string>();
    const look = () => {
      for (const drawn of document.querySelectorAll("[data-direction-id]"))
        ids.add(drawn.getAttribute("data-direction-id") ?? "");
    };
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-direction-id"],
    });
    return ids;
  });
  return { ids: () => seen.evaluate((ids) => [...ids]) };
}

async function hideBrowser(page: Page): Promise<void> {
  await page
    .locator(`${SHOWN_ENTRY} [data-panel-card-chrome]`)
    .getByRole("button", { name: "Hide", exact: true })
    .click();
  await expect(browsersOnStage(page)).toHaveCount(0);
}

test("a direction a card names is a link: resting shows its words, and a click or Enter opens it in Knowledge", async () => {
  const userDataDir = scratchDir("infinitary-direction-links-");
  await seedKnowledge(userDataDir);
  seedDirections(userDataDir);
  seedCards(userDataDir);
  const rows = () =>
    readKnowledgeData(userDataDir, (db) =>
      ["directions", "direction_history", "entries", "uses"].map(
        (table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
      ),
    );
  const before = rows();
  const { app, page } = await launchApp({ userDataDir, withMockProvider: true });
  const body = shownCardFrame(page);
  try {
    await resizeWindow(app, page, { width: 1600, height: 1000 });

    await test.step("both merge lines name the direction by its id alone, as a link", async () => {
      await showCard(page, ASK);
      await shownCard(page, ASK)
        .getByRole("button", { name: /^(Done|Got it)$/ })
        .click();
      await expect(shownCard(page, ASK)).toHaveCount(0);
      const past = await showPast(page);
      await expect(linkedReferences(past)).toHaveText([cited(ASKS)]);
      await expect(past.locator("body")).not.toContainText(ASKS.text);
      // Its saved line still quotes the words, which the card no longer draws.
      await showCard(page, OLD);
      await expect(linkedReferences(body)).toHaveText([cited(MERGES)]);
      await expect(body.locator("[data-merge-line]")).toHaveText(
        m.mergeDirectionSource({ id: cited(MERGES) }),
      );
      await showCard(page, NOTE);
      await expect(linkedReferences(body)).toHaveText([cited(MERGES), cited(MERGES)]);
      await expect(body.locator("body")).not.toContainText(MERGES.first);
    });

    await test.step("the host's line shows the revision it read, and the author's id the current one", async () => {
      const links = linkedReferences(body);
      await restOn(page, links.first());
      await expect(summaryWords(page)).toHaveText(MERGES.first);
      await expect(summaryFacts(page)).toHaveText(facts(1, m.cardDirectionRevised()));
      await expectClearOf(page, summary(page).locator("[data-direction-id]"), cardSurface(page));
      await links.first().dispatchEvent("pointerout");
      await expect(summary(page)).toHaveCount(0);

      await restOn(page, links.last());
      await expect(summaryFacts(page)).toHaveText(facts(2));
      expect(await summaryWords(page).textContent()).toBe(MERGES.text);
      await links.last().dispatchEvent("pointerout");
      await expect(summary(page)).toHaveCount(0);
    });

    await test.step("by keys the id is a stop whose focus shows its words, Escape lets them go and keeps the card, and Enter opens it", async () => {
      const link = linkedReferences(body).last();
      await pressKey(linkedReferences(body).first(), "Tab");
      await expect(link).toBeFocused();
      await expect(summaryWords(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(summary(page)).toHaveCount(0);
      await expect(shownCard(page, NOTE)).toBeVisible();
      await expect(link).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(browserCard(page)).toBeVisible();
      await expect(tab(page, "directions")).toHaveAttribute("aria-selected", "true");
      await expect(inspector(page)).toHaveAttribute("data-knowledge-inspector", MERGES.id);
      await hideBrowser(page);
      await expect(shownCard(page, NOTE)).toBeVisible();
    });

    await test.step("a retired direction says so, one longer than the window says where the rest is, and other words stay text", async () => {
      await showCard(page, WORDS);
      await expect(linkedReferences(body)).toHaveText([cited(RETIRED), cited(LONG)]);
      await restOn(page, reference(body, cited(RETIRED)));
      await expect(summaryFacts(page)).toHaveText(facts(2, m.cardKnowledgeRetired()));
      await expect(summary(page).locator("[data-direction-rest]")).toHaveCount(0);
      await reference(body, cited(RETIRED)).dispatchEvent("pointerout");
      await restOn(page, reference(body, cited(LONG)));
      await expect(summary(page).locator("[data-direction-rest]")).toHaveText(
        m.cardDirectionRest(),
      );
      await expectClearOf(page, summary(page).locator("[data-direction-id]"));
      await reference(body, cited(LONG)).dispatchEvent("pointerout");
      await expect(summary(page)).toHaveCount(0);
    });

    await test.step("a click on a past card opens its direction in Knowledge, and Hide returns to the card", async () => {
      await clickInBody(reference(await showPast(page), cited(ASKS)));
      await expect(browserCard(page)).toBeVisible();
      await expect(tab(page, "directions")).toHaveAttribute("aria-selected", "true");
      await expect(inspector(page)).toHaveAttribute("data-knowledge-inspector", ASKS.id);
      await expect(browser(page)).toContainText(ASKS.text);
      await hideBrowser(page);
      await expect(pastCard(page)).toBeVisible();
    });

    await test.step("a card's own page rests on and opens no direction its body does not name", async () => {
      await showCard(page, FORGER);
      await expect(linkedReferences(body)).toHaveText([cited(ASKS)]);
      // A page may call itself a new document, and is then heard as that one.
      await body
        .locator("body")
        .evaluate(() => parent.postMessage({ fm: 2, type: "ready", document: "forged" }, "*"));
      // An open waits for focus in the page it came from, so the page has it first.
      await focusOn(cardBodyElement(page, FORGER));
      const shown = await summariesShown(page);
      await forge(body, "forged", cited(ASKS), "rest");
      await expect(summaryWords(page)).toHaveText(ASKS.text);
      // Rested on while a summary shows, another direction's would take its place at once, with no dwell for the open to end.
      await forge(body, "forged", cited(UNNAMED), "rest");
      await forge(body, "forged", cited(UNNAMED), "open");
      // Sent after both, so once the summary goes both have been heard.
      await forge(body, "forged", cited(ASKS), "leave");
      await expect(summary(page)).toHaveCount(0);
      // Soft, so one run says which of the two a broken check let through.
      expect.soft(await shown.ids(), "summaries shown").toEqual([ASKS.id]);
      await expect(browsersOnStage(page)).toHaveCount(0);
      await forge(body, "forged", cited(ASKS), "open");
      await expect(inspector(page)).toHaveAttribute("data-knowledge-inspector", ASKS.id);
    });

    expect(rows(), "reading and opening directions wrote nothing").toEqual(before);
  } finally {
    await app.close();
  }
});
