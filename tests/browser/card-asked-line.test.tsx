import { RISK_DIMENSIONS, type RiskAssessment } from "@shared/risk";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  ASKED_LABELS,
  ASKED_SHOW_ALL,
  ASKED_SHOW_LESS,
  askedLabel,
  askedWords,
} from "../../src/renderer/src/cards/askedWords";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { intersects } from "./layout";
import {
  answerStack,
  bodyDrawn,
  cardLeave,
  inCardBody,
  inShown,
  shownEntry,
  stageAtRest,
} from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The "You asked" line (INF-1610, docs/card-authoring.md "The You asked
 * line"): a card about one of the captain's messages shows that message
 * under its title, from the saved message. The captain's words: "the UI
 * showing the captain's ask should be thoughtful about long messages. we
 * obviously don't want to display a whole wall of text there" - so a long
 * message shows two lines and opens with its paragraphs, then folds again.
 * INF-1963, the captain: "remove the 'show all' link and instead make the bubble expand on click".
 * The bubble itself takes clicks, Enter and Space; a short one is inert.
 * INF-2326, the captain: "when it comes from an automation, it should just
 * say it's ran by an automation and name which one" - so work an automation
 * filed names it without a bubble, work filed from a click shows the button
 * and what they wrote, and work from a task nobody asked for in words names
 * that task.
 * INF-23114's plan: the rows over a card's words, this message included,
 * scroll and grow in one body with them - so words beside a risk chart take
 * or give back its room as the message opens and folds.
 */

const SHORT_ASK = "what does the port flag do?";

const LONG_ASK = [
  "did something change about how we order the cards in the stack? this morning a card I had replied under jumped behind two newer notes, and then the merge card for the footer fix showed up first even though I had been reading the plan card.",
  "I'm not sure whether that's the new reply rule or something else. could you check what changed in the last few days, and whether the order is still the one we agreed on in the design skill?",
  "if it is a regression, please fix it, but keep the minimize behavior as it is.",
].join("\n\n");

const SHORT_TITLE = "It picks the port the app listens on";
const AUTOMATION = { name: "Nightly product audit", title: "Three packages have newer versions" };
const CLICK = {
  card: "Plan for clearer cards",
  choice: "File the picked improvements",
  written: "start them later, not now",
  title: "Filed the picked card improvements",
};
const REPLY = {
  card: "Release notes draft is ready",
  words: "update this with the new keyboard section",
  title: "Updated the release notes draft",
};
const FROM = {
  parent: "Cut tonight's alpha and report slow and new failures",
  title: "The slow journey now waits on its own signal",
};
const LONG_TITLE = "Yes: a card you replied under keeps its place";

const LONG_BODY =
  "<section>The stack keeps a card you replied under in its place while its author answers, so nothing newer jumps ahead of what you were reading, and the merge card for the footer fix came first only because its checks had just passed while the plan card was still waiting on your reply.</section>";
const LONG_RISK: RiskAssessment = {
  declared: Object.fromEntries(
    RISK_DIMENSIONS.map((dimension) => [
      dimension,
      { level: "low", why: "Only the order of waiting cards" },
    ]),
  ) as RiskAssessment["declared"],
};

/**
 * Where the long card's words stand against its risk chart: whether their
 * first line ends before the chart, and whether any line runs under it.
 */
async function wordsByChart(): Promise<{ narrowed: boolean; covered: boolean }> {
  const lines = await inCardBody(LONG_TITLE, () => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("section") as Element);
    return [...range.getClientRects()].map(({ x, y, width, height }) => ({ x, y, width, height }));
  });
  const frame = (await bodyDrawn(LONG_TITLE)).getBoundingClientRect();
  const chart = inShown("[data-risk-chart]").getBoundingClientRect();
  const [first] = lines;
  if (!first) throw new Error("The card's body drew no words");
  return {
    narrowed: frame.x + first.x + first.width <= chart.left,
    covered: lines.some((line) =>
      intersects({ ...line, x: line.x + frame.x, y: line.y + frame.y }, chart),
    ),
  };
}

const linesShown = (element: HTMLElement) =>
  Math.round(element.clientHeight / Number.parseFloat(getComputedStyle(element).lineHeight));

/** A person's drag across the first line of the bubble's words, as they select text to copy it. */
async function dragAcrossFirstLine(words: HTMLElement): Promise<void> {
  const { width } = words.getBoundingClientRect();
  const y = Number.parseFloat(getComputedStyle(words).lineHeight) / 2;
  await userEvent.dragAndDrop(words, words, {
    sourcePosition: { x: 1, y },
    targetPosition: { x: width - 1, y },
    steps: 8,
    force: true,
  });
}

/** A person's drag across the letters `from` up to `to` of the bubble's words. */
async function dragAcrossLetters(words: HTMLElement, from: number, to: number): Promise<void> {
  const text = words.firstChild as Text;
  const letter = (at: number) => {
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    return range.getBoundingClientRect();
  };
  const box = words.getBoundingClientRect();
  const first = letter(from);
  const last = letter(to - 1);
  await userEvent.dragAndDrop(words, words, {
    sourcePosition: { x: first.left + 1 - box.x, y: first.top + first.height / 2 - box.y },
    targetPosition: { x: last.right - 1 - box.x, y: last.top + last.height / 2 - box.y },
    steps: 8,
    force: true,
  });
}

async function shownCard(title: string): Promise<void> {
  await expect.element(page.getByRole("region", { name: title, exact: true })).toBeVisible();
  await stageAtRest();
}

test("a card shows the message it answers, folding a long one to two lines", async () => {
  const home = await seededHome({
    short: { ask: SHORT_ASK, title: SHORT_TITLE },
    long: { ask: LONG_ASK, title: LONG_TITLE, body: LONG_BODY, risk: LONG_RISK },
    automation: AUTOMATION,
    click: CLICK,
    reply: REPLY,
    from: FROM,
  });
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await openSize();
  await openWindow(bridge);
  const label = askedLabel({ at: Date.now() }).split("\u2003")[0] as string;

  await shownCard(SHORT_TITLE);
  expect(inShown("[data-card-asked-label]").textContent).toMatch(new RegExp(`^${label}\\s`));
  expect(inShown("[data-question-bubble-words]").textContent).toContain(
    askedWords(SHORT_ASK, false),
  );
  expect((inShown("[data-question-bubble]") as HTMLButtonElement).disabled).toBe(true);
  await dragAcrossFirstLine(inShown("[data-question-bubble-words]"));
  expect(getSelection()?.toString()).toBe(SHORT_ASK);
  await userEvent.click(cardLeave());

  await shownCard(LONG_TITLE);
  const words = inShown("[data-question-bubble-words]");
  const toggle = inShown("[data-question-bubble]");
  expect(words.textContent).toContain(askedWords(LONG_ASK, false));
  await expect.element(toggle).toHaveAccessibleName(ASKED_SHOW_ALL);
  await expect.element(page.getByText(ASKED_SHOW_ALL, { exact: true })).not.toBeInTheDocument();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(linesShown(words)).toBe(2);
  expect(words.scrollHeight > words.clientHeight).toBe(true);
  await dragAcrossFirstLine(words);
  expect(LONG_ASK.startsWith(getSelection()?.toString() ?? "")).toBe(true);
  expect(getSelection()?.toString().length).toBeGreaterThan(20);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const shownWords = words.textContent ?? "";
  const once = shownWords.indexOf("the ");
  const again = shownWords.indexOf("the ", once + 1);
  getSelection()?.removeAllRanges();
  await dragAcrossLetters(words, once, once + 3);
  expect(getSelection()?.toString()).toBe("the");
  await dragAcrossLetters(words, again, again + 3);
  expect(getSelection()?.toString()).toBe("the");
  expect(getSelection()?.anchorOffset).toBe(again);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  await expect.poll(wordsByChart).toEqual({ narrowed: true, covered: false });
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAccessibleName(ASKED_SHOW_LESS);
  await expect.element(page.getByText(ASKED_SHOW_LESS, { exact: true })).not.toBeInTheDocument();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(words.innerText).toContain(askedWords(LONG_ASK, true));
  expect(linesShown(words)).toBeGreaterThan(4);
  await expect.poll(wordsByChart).toEqual({ narrowed: false, covered: false });

  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAccessibleName(ASKED_SHOW_ALL);
  expect(linesShown(words)).toBe(2);
  await expect.poll(wordsByChart).toEqual({ narrowed: true, covered: false });
  toggle.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  await userEvent.keyboard(" ");
  await expect.poll(() => toggle.getAttribute("aria-expanded")).toBe("false");
  expect(linesShown(words)).toBe(2);
  const close = () => userEvent.click(cardLeave());
  await close();

  await shownCard(AUTOMATION.title);
  expect(inShown("[data-card-asked-label]").textContent).toMatch(
    new RegExp(`^${ASKED_LABELS.automation}\\s`),
  );
  expect(inShown("[data-card-asked-name]").textContent).toBe(AUTOMATION.name);
  expect(shownEntry()?.querySelector("[data-question-bubble]")).toBeNull();
  await close();

  // Work filed from a click shows the button's words and what was written with
  // it, and names the card the click was on (INF-2744); activating the label
  // opens that source card (issue #618).
  await shownCard(CLICK.title);
  const clickLabel = inShown("[data-card-asked-label]");
  expect(clickLabel.textContent).toMatch(
    new RegExp(`^${ASKED_LABELS.chose} on “${CLICK.card}”\\s`),
  );
  expect(clickLabel.getAttribute("data-card-asked-open")).toBe("card-plan");
  expect(inShown("[data-question-bubble-words]").textContent).toContain(
    `${CLICK.choice}\u2003${CLICK.written}`,
  );
  await userEvent.click(clickLabel);
  await shownCard(CLICK.card);
  await close();
  await shownCard(CLICK.title);
  await close();

  // Issue #618: work started from a reply typed under a card names that source
  // card and focuses it on the live stack when activated from the keyboard.
  await shownCard(REPLY.title);
  const replyLabel = inShown("[data-card-asked-label]");
  expect(replyLabel.textContent).toMatch(
    new RegExp(`^${ASKED_LABELS.replied} on “${REPLY.card}”\\s`),
  );
  expect(replyLabel.getAttribute("data-card-asked-open")).toBe("card-draft");
  expect(inShown("[data-question-bubble-words]").textContent).toContain(REPLY.words);
  // Reach the origin button via real Tab navigation rather than synthetic focus().
  (document.activeElement as HTMLElement | null)?.blur();
  let reachedReplyLabel = false;
  for (let i = 0; i < 12; i += 1) {
    await userEvent.keyboard("{Tab}");
    if (document.activeElement === replyLabel) {
      reachedReplyLabel = true;
      break;
    }
  }
  expect(reachedReplyLabel).toBe(true);
  await userEvent.keyboard("{Enter}");
  await shownCard(REPLY.card);
  await close();

  await shownCard(FROM.title);
  expect(inShown("[data-card-asked-label]").textContent).toMatch(/^From [A-Z]+-\d+$/);
  expect(inShown("[data-card-asked-name]").textContent).toBe(FROM.parent);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
