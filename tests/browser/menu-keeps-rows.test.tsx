import type { BuildMenu } from "@shared/buildMenu";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { ReviewModels } from "@shared/reviewModels";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { drawnAgain, slowReads } from "./slowReads";
import { bodyDrawn, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A button menu on a card opens again with the rows it last had. The
 * captain's words: "right now the dropdown next to 'approve and build' seems
 * to reload every single time i click it. why don't we cache it per card, so
 * if i need to adjust several settings in a row, i don't need to wait for the
 * reload every single time?" The task's goal adds: the menu reads again
 * behind the rows without moving them under the pointer or losing a pick, a
 * failed reading keeps them, and a picked computer is never offered models it
 * does not have.
 */

const TITLE = "Plan: read the meter on its first paint";
const OPUS = "anthropic/claude-opus-5-6";
const SONNET = "anthropic/claude-sonnet-5-6";
const MENU: Extract<BuildMenu, { ok: true }> = {
  ok: true,
  computers: [
    { id: "this-mac", name: "Kestrel" },
    { id: "dev-mini", name: "Harbor mini" },
  ],
  models: [{ key: OPUS, name: "Opus 5.6", level: "high" }],
  merging: true,
};
/** The same menu once the second computer left. */
const ONE_COMPUTER: BuildMenu = { ...MENU, computers: [] };
/** What the second computer can run. */
const ON_THE_MINI: BuildMenu = {
  ...MENU,
  models: [{ key: SONNET, name: "Sonnet 5.6", level: "medium" }],
};
const REVIEWERS: ReviewModels = {
  ok: true,
  levels: [
    {
      level: "high",
      auto: { key: OPUS, name: "Opus 5.6" },
      models: [{ key: OPUS, name: "Opus 5.6", provider: "Claude" }],
    },
  ],
};
const EVERY_ROW = ["usual", "computer", "start", "model", "priority", "merging"];
const WITHOUT_COMPUTER = EVERY_ROW.filter((id) => id !== "computer");

const found = (id: string) => document.querySelector<HTMLElement>(`[data-menu-item="${id}"]`);
const shown = async (id: string) => {
  await expect.poll(() => found(id), { message: `the menu shows ${id}` }).not.toBeNull();
  return found(id) as HTMLElement;
};
/** The rows of the menu's first panel, or of the choices open beside it. */
const rows = (panel: "first" | "beside" = "first") =>
  [
    ...(document
      .querySelectorAll('[role="menu"]')
      [panel === "first" ? 0 : 1]?.querySelectorAll("[data-menu-item]") ?? []),
  ].map((row) => row.getAttribute("data-menu-item"));
const value = (id: string) => found(id)?.querySelector("[data-build-value]")?.textContent;
const line = () =>
  [...document.querySelectorAll("[data-build-picks] > span")].map((part) => part.textContent);
const chevron = (mark: "build" | "review-model") => inShown(`[data-${mark}-menu]`);
const menuGone = () => expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();

/** Opens a menu and reads its rows as they stand before any reading is answered. */
async function open(mark: "build" | "review-model" = "build"): Promise<(string | null)[]> {
  await userEvent.click(chevron(mark));
  await expect.poll(() => rows().length).toBeGreaterThan(0);
  return rows();
}

async function close(): Promise<void> {
  await userEvent.keyboard("{Escape}");
  await menuGone();
}

/** Picks a row's choice in the open menu. */
async function choose(row: string, choice: string): Promise<void> {
  await userEvent.hover(await shown(row));
  await userEvent.click(await shown(choice));
  await menuGone();
}

test("a card's button menus open again with the rows they last had, however slow the next reading is", {
  timeout: 90_000,
}, async () => {
  const home = subscribed(await seededHome({ title: TITLE }));
  const [card] = home["inf:cards:list"] as Card[];
  if (!card) throw new Error("The seeded home lists no plan card");
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:draft", draftStandIn([untouchedDraft(card)]).change);
  const settings = slowReads(bridge, "inf:cards:build-menu");
  const reviewers = slowReads(bridge, "inf:cards:review-models");
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  // Section: the first opening has nothing to show yet, and its rows come with the answer.
  expect(await open()).toEqual(["usual", "reading"]);
  settings.answer(MENU);
  await shown("merging");
  expect(rows()).toEqual(EVERY_ROW);

  // Section: several settings in a row, each opening's reading still unanswered.
  await choose("priority", "priority:high");
  expect(await open()).toEqual(EVERY_ROW);
  expect(value("priority")).toBe(m.uiTaskPriorityHigh());
  await choose("model", `model:${OPUS}`);
  expect(await open()).toEqual(EVERY_ROW);
  await choose("merging", "merging:own");
  await expect.poll(line).toEqual(["Opus 5.6", "High priority", "Merges on its own"]);
  expect(settings.count()).toBe(3);

  // Section: what changed since comes up in place while the pointer is on none of the rows.
  expect(await open()).toEqual(EVERY_ROW);
  settings.answer(ONE_COMPUTER);
  await expect.poll(() => rows()).toEqual(WITHOUT_COMPUTER);
  await close();

  // Section: with the pointer on a row nothing moves until the menu closes, and the next opening has it.
  expect(await open()).toEqual(WITHOUT_COMPUTER);
  await userEvent.hover(await shown("priority"));
  settings.answer(MENU);
  await drawnAgain();
  expect(rows()).toEqual(WITHOUT_COMPUTER);
  await userEvent.hover(await shown("model"));
  await shown(`model:${OPUS}`);
  expect(rows()).toEqual(WITHOUT_COMPUTER);
  await close();
  expect(await open()).toEqual(EVERY_ROW);

  // Section: a reading that fails keeps the rows and every pick.
  settings.fail("The connection went.");
  await drawnAgain();
  expect(rows()).toEqual(EVERY_ROW);
  expect(line()).toEqual(["Opus 5.6", "High priority", "Merges on its own"]);

  // Section: a picked computer is asked for its models at once, and shows no other computer's meanwhile.
  await choose("computer", "computer:dev-mini");
  expect(settings.request()).toEqual([card.id, "approve", "dev-mini"]);
  expect(await open()).toEqual(EVERY_ROW);
  expect(value("computer")).toBe("Harbor mini");
  await userEvent.hover(await shown("model"));
  await expect.poll(() => rows("beside")).toEqual(["model:usual", "model:reading"]);
  // By keyboard, the row that said so held the focus: it stays among the models as they come.
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}{ArrowDown}");
  expect(document.activeElement).toBe(found("model:reading"));
  settings.answer(ON_THE_MINI);
  await expect.poll(() => rows("beside")).toEqual(["model:usual", `model:${SONNET}`]);
  expect(document.activeElement).toBe(found("model:usual"));
  await close();

  // Section: back on the first computer, its own rows are still there.
  await open();
  await choose("computer", "computer:usual");
  await open();
  await userEvent.hover(await shown("model"));
  await expect.poll(() => rows("beside")).toEqual(["model:usual", `model:${OPUS}`]);
  await close();

  // Section: a review button's model menu keeps its rows the same way.
  expect(await open("review-model")).toEqual(["auto", "reading"]);
  reviewers.answer(REVIEWERS);
  await choose("level:high", `model:high:${OPUS}`);
  expect(await open("review-model")).toEqual(["auto", "level:high"]);
  reviewers.fail("The connection went.");
  await drawnAgain();
  expect(rows()).toEqual(["auto", "level:high"]);
  expect(found("level:high")?.getAttribute("aria-current")).toBe("true");
  await close();
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
