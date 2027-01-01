import type { AllowKind } from "@shared/allowMenu";
import type { Card } from "@shared/cards";
import { beforeAll, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CARD_DRAG_MIN, CARD_SIZES } from "../../src/renderer/src/cards/cardGeometry";
import { type FakeBridge, fakeBridge } from "./bridge";
import { box, frames, part, shown } from "./cardBodyRoom";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { answerStack, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * INF-14504, filed while building INF-14372: the approval card of a kept
 * GitHub write that offers Yes, and make it standing beside Only this time,
 * Allow for this task, Always allow here and Not now wrapped four of its
 * five labels onto two lines each at the card's usual width. The goal: it
 * draws every button label on one line there (design skill ResponseCard
 * footer rule). INF-18859 joined the four yeses into one Allow button with a
 * menu, so the rule holds for each yes the button can name. Data: the host's
 * own approval card for a side-effect task's reply on its project's issue,
 * with and without the words its crewmate offered to make standing.
 */

const INPUT = {
  task: "Reply on meterlab's cold start issue",
  reason: "Tell the reporter the cold start fix shipped.",
  reply: "Thanks for the report: the cold start fix shipped in 2.4.0.",
  standing: "Post replies that thank reporters and name the release on meterlab's issues",
};

/** A footer button as the captain sees it: its label, how many lines the label takes, and its box. */
type Drawn = {
  label: string;
  lines: number;
  box: DOMRect;
  isDefault: boolean;
  chat: boolean;
};

/** The button's outline: the Allow button's is the pill around its words and its menu's chevron. */
const outline = (button: Element) => box(button.closest("[data-allow-split]") ?? button);

function drawnButtons(): Drawn[] {
  const actions = part("[data-card-actions]") as HTMLElement;
  // The chevron draws a mark and no words, inside the Allow button's outline.
  const buttons = actions.querySelectorAll<HTMLButtonElement>("button:not([data-allow-menu])");
  return [...buttons].map((button) => {
    const range = document.createRange();
    const tops = new Set<number>();
    let label = "";
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // The label only: the key and the unshown pending words are hidden from reading too.
      if (node.parentElement?.closest('[aria-hidden="true"]') || !node.textContent?.trim())
        continue;
      label += node.textContent;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) tops.add(Math.round(rect.top));
    }
    return {
      label: label.trim(),
      lines: tops.size,
      box: outline(button),
      isDefault: button.hasAttribute("data-card-action-default"),
      chat: button.hasAttribute("data-card-chat"),
    };
  });
}

/** The room inside the buttons' row, and the gap its groups put between two buttons. */
function rowRoom(): { width: number; gap: number } {
  const actions = part("[data-card-actions]") as HTMLElement;
  const style = getComputedStyle(actions);
  return {
    width:
      actions.clientWidth -
      Number.parseFloat(style.paddingInlineStart) -
      Number.parseFloat(style.paddingInlineEnd),
    gap: Number.parseFloat(style.columnGap),
  };
}

async function footerOf(offered: Card) {
  await expect
    .element(page.getByRole("region", { name: offered.title, exact: true }))
    .toBeVisible();
  // Not now, Allow and Chat.
  await expect.poll(() => drawnButtons().length).toBe(3);
  await stageAtRest();
  await frames(4);
  return drawnButtons();
}

/** The footer rule (design skill ResponseCard) for a card whose Allow button reads `named`, at `where`. */
function expectFooterRule(named: string, drawn: Drawn[], where: string) {
  expect(drawn.map((button) => button.label)).toEqual(expect.arrayContaining(["Not now", named]));
  expect(
    drawn.filter((button) => button.lines !== 1).map((button) => button.label),
    `labels drawn on more than one line, ${where}`,
  ).toEqual([]);
  // The default never sits alone on a row: Chat shares the last one, at its trailing edge.
  const rows = [...new Set(drawn.map((button) => Math.round(button.box.top)))];
  const last = Math.max(...rows);
  const recommended = drawn.find((button) => button.isDefault);
  const chat = drawn.find((button) => button.chat);
  expect(recommended && Math.round(recommended.box.top), `the default, ${where}`).toBe(last);
  expect(chat && Math.round(chat.box.top), `Chat, ${where}`).toBe(last);
  expect(chat?.box.right).toBeCloseTo(Math.max(...drawn.map((button) => button.box.right)), 0);
  // Buttons that fit one row keep one: a second row comes only for what does not fit.
  const room = rowRoom();
  const oneRow =
    drawn.reduce((sum, button) => sum + button.box.width, 0) + room.gap * (drawn.length - 1);
  if (oneRow <= room.width + 0.5)
    expect(rows, `a footer that fits one row, ${where}`).toHaveLength(1);
}

const surfaceWidth = () => box(shown("[data-card-surface]") as HTMLElement).width;
const rightEdge = () =>
  document.querySelector<HTMLElement>('[data-card-edge="right"]') as HTMLElement;

/**
 * Narrows the shown card one key step at a time on its right edge, as the
 * captain's keyboard does, down to its narrowest, and runs `check` at each
 * width: every button there fits its row alone.
 */
async function atEveryWidth(check: (where: string) => Promise<void>) {
  while (Number(rightEdge().getAttribute("aria-valuenow")) > CARD_DRAG_MIN) {
    const before = surfaceWidth();
    rightEdge().focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(surfaceWidth).toBeLessThan(before);
    await stageAtRest();
    await check(`${Math.round(surfaceWidth())} px wide`);
  }
}

/** Every yes the two cards offer, by its kind, with the words its button takes. */
const BUTTONS: [AllowKind, string][] = [
  ["once", "Allow only this time"],
  ["task", "Allow for this task"],
  ["place", "Always allow here"],
  ["standing", "Allow and make it standing"],
];

let bridge: FakeBridge;
let cards: Card[];
let drafts: ReturnType<typeof draftStandIn>;

beforeAll(async () => {
  const home = subscribed(await seededHome(INPUT));
  bridge = fakeBridge(home);
  answerStack(bridge, home);
  cards = home["inf:cards:list"] as Card[];
  drafts = draftStandIn(cards.map(untouchedDraft));
  await openSize();
  await openWindow(bridge);
});

// One test a card: both cards' widths and yeses together take most of one test's time limit in CI.
test.each([
  { card: "with Yes, and make it standing", yeses: BUTTONS },
  { card: "without it", yeses: BUTTONS.filter(([kind]) => kind !== "standing") },
])(
  "the approval card $card draws every label on one line at every width whichever yes its Allow button names, that button beside Chat",
  async ({ yeses }) => {
    // Each yes the button can name, and Not now.
    const offered = cards.find((each) => each.actions.length === yeses.length + 1) as Card;
    bridge.push("inf:cards", [offered]);
    const check = async (where: string) => {
      for (const [kind, named] of yeses) {
        bridge.push("inf:cards:draft", drafts.elsewhere(offered.id, { allow: kind }));
        await expect
          .poll(() => drawnButtons().find((button) => button.isDefault)?.label)
          .toBe(named);
        expectFooterRule(named, await footerOf(offered), `${named}, ${where}`);
      }
    };
    await check("at the usual width");
    expect(surfaceWidth(), "the card's usual width").toBeCloseTo(CARD_SIZES.wide, 0);
    await atEveryWidth(check);
    expect([...new Set(bridge.unanswered)]).toEqual([]);
  },
);
