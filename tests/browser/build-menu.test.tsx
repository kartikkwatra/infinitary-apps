import type { BuildMenu } from "@shared/buildMenu";
import type { StoredBuildSettings } from "@shared/buildSettings";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { speak } from "./languageSweep";
import { bodyDrawn, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The settings menu on a ready plan's approval (INF-21588's plan, part
 * build-menu). The captain's words: "i would consider a dropdown menu on the
 * approve and build button, like how we did on critique", for "other things a
 * user may want to override", and "don't bloat the UI". The approved plan:
 * the menu opens on Usual settings, checked while nothing is picked; each of
 * five rows shows its value; a pick starts nothing, stands in one line above
 * the buttons in every window, and the press carries it; Usual settings or
 * Delete clears every pick; a plain press sends none.
 * `build-menu-older-home.test.tsx` holds a home that cannot take the picks.
 */

const TITLE = "Plan: read the meter on its first paint";
const APPROVE = "Approve and build";
const PHONE = { width: 393, height: 852 };
const HELD = "Not yet.";
const MENU: BuildMenu = {
  ok: true,
  computers: [
    { id: "this-mac", name: "Kestrel" },
    { id: "dev-mini", name: "Harbor mini" },
  ],
  models: [
    { key: "anthropic/claude-opus-5-6", name: "Opus 5.6", level: "high" },
    { key: "openai/gpt-5.6", name: "GPT-5.6", level: "medium", miss: "spent" },
  ],
  merging: true,
};
const EVERY_PICK = (zone: string): StoredBuildSettings => ({
  actionId: "approve",
  settings: {
    computer: "dev-mini",
    start: { time: "23:45", zone },
    model: "anthropic/claude-opus-5-6",
    priority: "high",
    merging: "own",
  },
  names: { computer: "Harbor mini", model: "Opus 5.6" },
});

const approve = () => inShown("[data-build-split] [data-card-action-default]");
const chevron = () => inShown("[data-build-menu]");
const line = () =>
  [...document.querySelectorAll("[data-build-picks] > span")].map((part) => part.textContent);
const found = (id: string) => document.querySelector<HTMLElement>(`[data-menu-item="${id}"]`);
const shown = async (id: string) => {
  await expect.poll(() => found(id)).not.toBeNull();
  return found(id) as HTMLElement;
};
const value = (id: string) => found(id)?.querySelector("[data-build-value]")?.textContent;
const menuGone = () => expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();

/** Opens a row's choices by pointer and picks one. */
async function pick(row: string, choice: string): Promise<void> {
  await userEvent.click(chevron());
  await userEvent.hover(await shown(row));
  await userEvent.click(await shown(choice));
  await menuGone();
}

async function openPlan() {
  const home = subscribed(await seededHome({ title: TITLE }));
  const [card] = home["inf:cards:list"] as Card[];
  if (!card) throw new Error("The seeded home lists no plan card");
  const drafts = draftStandIn([untouchedDraft(card)]);
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:draft", drafts.change);
  bridge.answer("inf:cards:act", { refusal: HELD });
  bridge.answer("inf:cards:build-menu", MENU);
  return { bridge, card, drafts };
}

test("a plan's approval opens a menu of settings whose picks stand above it and go with its press", {
  timeout: 90_000,
}, async () => {
  const { bridge, card, drafts } = await openPlan();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const keptPicks = () => bridge.requests("inf:cards:draft").at(-1)?.[1]?.buildSettings;
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  // Section: the card reads as it did, with one arrow more and no line.
  expect(approve().textContent).toContain(APPROVE);
  expect(line()).toEqual([]);

  // Section: by keyboard, the menu opens on Usual settings, checked, then each row with its value now.
  chevron().focus();
  await userEvent.keyboard("{ArrowDown}");
  await shown("merging");
  expect(document.activeElement).toBe(found("usual"));
  expect(found("usual")?.getAttribute("aria-checked")).toBe("true");
  expect(
    [...document.querySelectorAll("[data-menu-item]")].map((row) =>
      row.getAttribute("data-menu-item"),
    ),
  ).toEqual(["usual", "computer", "start", "model", "priority", "merging"]);
  expect(["computer", "start", "model", "priority", "merging"].map(value)).toEqual([
    "Automatic",
    "As soon as it can",
    "Automatic",
    "Normal",
    "As this project does",
  ]);

  // Section: a pick by key closes the menu, gives focus back, stands in the line and starts nothing.
  await userEvent.keyboard("{ArrowDown}{ArrowRight}");
  await shown("computer:dev-mini");
  expect(found("computer:usual")?.getAttribute("aria-checked")).toBe("true");
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  await menuGone();
  await expect.poll(() => document.activeElement).toBe(chevron());
  await expect.poll(line).toEqual(["Harbor mini"]);
  expect(approve().textContent).toContain(APPROVE);
  expect(chevron().getAttribute("aria-label")).toContain("Harbor mini");
  // The button's own line and the pick are both heard (INF-23176's ask: give the line to screen readers).
  expect(approve().getAttribute("aria-description")).toBe(
    "Two builds start now; the old meter stays until the first merges.\u2003Harbor mini",
  );
  expect(bridge.requests("inf:cards:act")).toEqual([]);
  // The menu reads what that computer can run when it opens next.
  await userEvent.keyboard("{ArrowDown}");
  await shown("model");
  expect(bridge.requests("inf:cards:build-menu").at(-1)).toEqual([card.id, "approve", "dev-mini"]);
  expect(value("computer")).toBe("Harbor mini");
  expect(found("usual")?.getAttribute("aria-checked")).toBe("false");
  await userEvent.keyboard("{Escape}");
  await menuGone();

  // Section: a model that cannot take the work now is dim with why, and a click on it picks nothing.
  await userEvent.click(chevron());
  await userEvent.hover(await shown("model"));
  const spent = await shown("model:openai/gpt-5.6");
  expect(spent.getAttribute("aria-disabled")).toBe("true");
  expect(spent.textContent).toContain(m.recordModelMenuMissSpent());
  spent.click();
  expect(line()).toEqual(["Harbor mini"]);
  await userEvent.click(await shown("model:anthropic/claude-opus-5-6"));
  await menuGone();
  await expect.poll(line).toEqual(["Harbor mini", "Opus 5.6"]);

  // Section: a start time counts only once Set or Enter picks it, and reads in the person's clock.
  await userEvent.click(chevron());
  await userEvent.hover(await shown("start"));
  await expect.poll(() => document.querySelector("[data-build-time]")).not.toBeNull();
  const time = document.querySelector("[data-build-time]") as HTMLInputElement;
  expect(time.value).toBe("03:00");
  await userEvent.fill(time, "23:45");
  expect(line()).toEqual(["Harbor mini", "Opus 5.6"]);
  await userEvent.keyboard("{Enter}");
  await menuGone();
  await expect.poll(line).toEqual(["Harbor mini", "Starts at 11:45 PM", "Opus 5.6"]);

  // Section: with every row picked the line names each in the rows' order, and the draft keeps them.
  await pick("priority", "priority:high");
  await pick("merging", "merging:own");
  await expect
    .poll(line)
    .toEqual([
      "Harbor mini",
      "Starts at 11:45 PM",
      "Opus 5.6",
      "High priority",
      "Merges on its own",
    ]);
  await expect.poll(keptPicks).toEqual(EVERY_PICK(zone));
  expect(bridge.requests("inf:cards:act")).toEqual([]);

  // Section: the press carries what the line shows, and only that.
  await userEvent.click(approve());
  await expect.poll(() => bridge.requests("inf:cards:act").length).toBe(1);
  const pressed = bridge.requests("inf:cards:act")[0];
  expect(pressed?.slice(0, 2)).toEqual([card.id, "approve"]);
  expect(pressed?.[3]).toMatchObject({ buildSettings: EVERY_PICK(zone).settings });

  // Section: Delete on the arrow clears every pick; Usual settings does too, and one row's first choice only its own.
  await stageAtRest();
  chevron().focus();
  await userEvent.keyboard("{Delete}");
  await expect.poll(line).toEqual([]);
  await expect.poll(keptPicks).toBeNull();
  await pick("priority", "priority:low");
  await pick("merging", "merging:asks");
  await expect.poll(line).toEqual(["Low priority", "Asks first"]);
  await pick("priority", "priority:usual");
  await expect.poll(line).toEqual(["Asks first"]);
  await userEvent.click(chevron());
  await userEvent.click(await shown("usual"));
  await menuGone();
  await expect.poll(line).toEqual([]);

  // Section: a plain press carries no settings.
  await userEvent.click(approve());
  await expect.poll(() => bridge.requests("inf:cards:act").length).toBe(2);
  expect(bridge.requests("inf:cards:act")[1]?.[3] ?? {}).not.toHaveProperty("buildSettings");

  // Section: another window's picks show here as they arrive.
  await expect.poll(keptPicks).toBeNull();
  bridge.push(
    "inf:cards:draft",
    drafts.elsewhere(card.id, { buildSettings: EVERY_PICK("Asia/Tokyo") }),
  );
  await expect.poll(() => line().length).toBe(5);
  expect([...new Set(bridge.unanswered)]).toEqual([]);

  // Section: a paired phone's browser keeps the buttons, line and menu inside its width, in every language.
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  await page.viewport(PHONE.width, PHONE.height);
  await expect
    .element(page.getByRole("tab", { name: m.phoneTabHome(), exact: true }))
    .toBeVisible();
  for (const tag of [...m.CATALOG_LANGUAGES, "en-XA"]) {
    speak(tag);
    await expect
      .poll(() => chevron().getAttribute("aria-label"), { message: tag })
      .toContain(m.recordMergingOnItsOwn());
    await stageAtRest();
    for (const part of ["[data-build-split]", "[data-build-picks]"]) {
      const box = inShown(part).getBoundingClientRect();
      expect(box.left, `${tag} ${part}`).toBeGreaterThanOrEqual(0);
      expect(box.right, `${tag} ${part}`).toBeLessThanOrEqual(PHONE.width);
    }
    await userEvent.click(chevron());
    await shown("merging");
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    const inside = () => {
      const box = menu.getBoundingClientRect();
      return box.left >= 0 && box.right <= PHONE.width && box.bottom <= PHONE.height;
    };
    await expect.poll(inside, { message: tag }).toBe(true);
    for (const row of [menu, ...menu.querySelectorAll<HTMLElement>("[data-menu-item]")])
      expect(row.scrollWidth, `${tag} ${row.textContent}`).toBeLessThanOrEqual(row.clientWidth);
    await userEvent.keyboard("{Escape}");
    await menuGone();
  }
  speak("en");
});
