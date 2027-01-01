import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { SECRETS_WORDS } from "@shared/secrets";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { speak } from "./languageSweep";
import { centreOf, expectGrownFrom, firstFrame } from "./popoverGrowth";
import { bodyDrawn, inCardBody, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * One Allow button with a menu of which yes (INF-18859). The captain's ask:
 * "we should give the "allow" button a dropdown to select "which kind of
 * yes", rather than adding more and more buttons". The approved plan: the
 * rows run narrowest to widest, a pick starts nothing and changes the
 * button's words and the one line above it, every window shows it, a card
 * that no longer offers it returns to its start, and the press sends the
 * picked yes's own action with the offer it was drawn from. Data: the host's
 * own approval card for a task's change on GitHub.
 */

const INPUT = {
  task: "Label the meterlab issues nobody has answered since spring",
  shortTitle: "Label old issues",
  reason: "Mark issue 14 stale so its reporter can answer.",
};
const TITLE = "Let “Label old issues” change octo/meterlab on GitHub?";
const PHONE = { width: 393, height: 852 };
const HELD = "Not this time.";

const ONCE = { button: "Allow only this time", reach: "Covers this one request." };
const TASK = {
  button: "Allow for this task",
  reach:
    "Covers any add or change in octo/meterlab, until the task closes. Deleting anything in it still asks.",
};
const HERE = {
  button: "Always allow here",
  reach:
    "Covers any add or change in octo/meterlab, from any task, until you remove it in Settings.",
};

const allow = () => inShown("[data-allow-split] [data-card-action-default]");
const chevron = () => inShown("[data-allow-menu]");
const reach = () => inShown("[data-allow-reach]").textContent?.trim();
const row = (name: string) => page.getByRole("menuitemradio", { name });

async function expectNamed(yes: { button: string; reach: string }): Promise<void> {
  await expect.poll(() => allow().textContent).toContain(yes.button);
  await expect.poll(reach).toBe(yes.reach);
  expect(chevron().getAttribute("aria-label")).toContain(yes.button);
}

test("a card's yeses are one Allow button whose menu picks which one a press gives", {
  timeout: 90_000,
}, async () => {
  const home = subscribed(await seededHome(INPUT));
  const listed = home["inf:cards:list"] as Card[];
  const card = listed.find((each) => each.actions.length === 4) as Card;
  const narrowed = listed.find((each) => each.actions.length === 3) as Card;
  const drafts = draftStandIn([untouchedDraft(card)]);
  const bridge = fakeBridge({ ...home, "inf:cards:list": [card] });
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:draft", drafts.change);
  bridge.answer("inf:cards:act", { refusal: HELD });
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  // Section: one button starts on the card's default, beside Not now, with its one line.
  await expectNamed(ONCE);
  expect(
    [...inShown("[data-card-actions]").querySelectorAll("button")].filter((button) =>
      /allow|only this time/i.test(button.textContent ?? ""),
    ),
  ).toEqual([allow()]);

  // Section: the body's own button lines, which older windows still read, are not drawn twice.
  expect(
    await inCardBody(TITLE, () => {
      const lines = document.querySelector("dl.inf-asks-buttons");
      return lines && getComputedStyle(lines).display;
    }),
  ).toBe("none");
  expect(
    await inCardBody(TITLE, () => document.querySelector("[data-inf-ask-asks]")?.textContent),
  ).toBe("Your last yes to this task was Only this time.");

  // Section: the menu grows from its button's centre and fades where it stood (design skill,
  // Motion: "Popovers ... grow from their button's centre").
  const { panel, rest } = await expectGrownFrom('[role="menu"]', centreOf(chevron()), () =>
    chevron().click(),
  );
  const closing = firstFrame('[role="menu"]', panel, { attributeFilter: ["aria-hidden"] });
  await userEvent.keyboard("{Escape}");
  const { move: fading } = await closing;
  // Held at its first frame, the fade has drawn whatever else closing changed two frames on.
  for (const _ of [1, 2]) await new Promise(requestAnimationFrame);
  const left = panel.getBoundingClientRect();
  expect([left.x, left.y]).toEqual([rest.x, rest.y]);
  fading?.finish();
  await expect.element(row("Only this time")).not.toBeInTheDocument();

  // Section: by keyboard, the rows run narrowest to widest, the lasting one set apart, the start checked.
  chevron().focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(row("Only this time")).toHaveAttribute("aria-checked", "true");
  const menu = page.getByRole("menu", { name: "Which yes" }).element();
  expect(
    [...menu.querySelectorAll('[role="menuitemradio"], hr')].map((part) =>
      part.localName === "hr"
        ? "separator"
        : ["Only this time", "For this task", "Always here"].find((name) =>
            part.textContent?.startsWith(name),
          ),
    ),
  ).toEqual(["Only this time", "For this task", "separator", "Always here"]);

  // Section: Esc closes it and changes nothing.
  await userEvent.keyboard("{Escape}");
  await expect.element(row("Only this time")).not.toBeInTheDocument();
  expect(document.activeElement).toBe(chevron());
  await expectNamed(ONCE);

  // Section: a pick by key changes the words and the line, gives focus back to the chevron and runs nothing.
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(row("Only this time")).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expectNamed(TASK);
  await expect.poll(() => document.activeElement).toBe(chevron());
  expect(bridge.requests("inf:cards:act")).toEqual([]);
  await expect.poll(() => bridge.requests("inf:cards:draft").at(-1)?.[1]?.allow).toBe("task");

  // Section: Delete on the chevron goes back to the card's start.
  await userEvent.keyboard("{Delete}");
  await expectNamed(ONCE);
  await expect.poll(() => bridge.requests("inf:cards:draft").at(-1)?.[1]?.allow).toBeNull();

  // Section: a pick by pointer, and the press sends that yes's own action with the offer drawn.
  await userEvent.click(chevron());
  await userEvent.click(row("For this task"));
  await expectNamed(TASK);
  await userEvent.click(allow());
  await expect.poll(() => bridge.requests("inf:cards:act").length).toBe(1);
  const [cardId, actionId, , , submission] = bridge.requests("inf:cards:act")[0] ?? [];
  expect([cardId, actionId]).toEqual([card.id, "task"]);
  expect(submission).toMatchObject({ offerId: card.offerId });

  // Section: another window's pick shows here as it arrives.
  await expect.poll(() => bridge.requests("inf:cards:draft").at(-1)?.[1]?.allow).toBe("task");
  bridge.push("inf:cards:draft", drafts.elsewhere(card.id, { allow: "place" }));
  await expectNamed(HERE);

  // Section: a revision that no longer offers the pick returns to the card's start.
  bridge.push("inf:cards", [{ ...narrowed, id: card.id, lifecycleId: card.lifecycleId }]);
  await stageAtRest();
  await expectNamed(ONCE);
  await userEvent.click(chevron());
  await expect.element(row("For this task")).toBeVisible();
  await expect.element(row("Always here")).not.toBeInTheDocument();
  expect([...new Set(bridge.unanswered)]).toEqual([]);

  // Section: a paired phone's browser draws the same button and menu inside its width, in every language's words.
  await userEvent.keyboard("{Escape}");
  await expect.element(row("For this task")).not.toBeInTheDocument();
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  await page.viewport(PHONE.width, PHONE.height);
  await expect
    .element(page.getByRole("tab", { name: m.phoneTabHome(), exact: true }))
    .toBeVisible();
  bridge.push("inf:cards", [card]);
  bridge.push("inf:cards:draft", drafts.elsewhere(card.id, { allow: "place" }));
  await stageAtRest();
  await expectNamed(HERE);
  const outside = (part: Element) => {
    const box = part.getBoundingClientRect();
    return box.left < 0 || box.right > PHONE.width || box.top < 0 || box.bottom > PHONE.height;
  };
  for (const tag of [...m.CATALOG_LANGUAGES, "en-XA"]) {
    speak(tag);
    // Whichever yes the button names, every button of the footer stays between the card's edges.
    for (const [kind, words] of [
      ["once", m.allowButtonOnce()],
      ["task", SECRETS_WORDS.task],
      ["place", m.integrationsAskAlwaysHere()],
    ] as const) {
      bridge.push("inf:cards:draft", drafts.elsewhere(card.id, { allow: kind }));
      await expect.poll(() => allow().textContent, { message: tag }).toContain(words);
      await stageAtRest();
      const footer = inShown("[data-card-actions]");
      const { left, right } = footer.getBoundingClientRect();
      const { paddingLeft, paddingRight } = getComputedStyle(footer);
      const past = [...footer.querySelectorAll("button")].filter((button) => {
        const box = button.getBoundingClientRect();
        return (
          box.left < left + Number.parseFloat(paddingLeft) - 1 ||
          box.right > right - Number.parseFloat(paddingRight) + 1
        );
      });
      expect(
        past.map((button) => button.textContent),
        `${tag} ${kind}`,
      ).toEqual([]);
    }
    await expect
      .poll(() => chevron().getAttribute("aria-label"))
      .toContain(m.integrationsAskAlwaysHere());
    await stageAtRest();
    const [words, arrow] = [allow().getBoundingClientRect(), chevron().getBoundingClientRect()];
    expect(outside(inShown("[data-allow-split]")), tag).toBe(false);
    expect(allow().scrollWidth, tag).toBeLessThanOrEqual(allow().clientWidth);
    expect(Math.abs(words.top - arrow.top), tag).toBeLessThanOrEqual(1);
    expect(Math.abs(words.bottom - arrow.bottom), tag).toBeLessThanOrEqual(1);
    await userEvent.click(chevron());
    const menu = page.getByRole("menu", { name: m.allowMenuHead(), exact: true });
    await expect.element(menu).toBeVisible();
    await expect.poll(() => outside(menu.element()), { message: tag }).toBe(false);
    for (const part of [menu, ...menu.getByRole("menuitemradio").all()].map((one) => one.element()))
      expect(part.scrollWidth, tag).toBeLessThanOrEqual(part.clientWidth);
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
  }
  speak("en");
  expect(document.documentElement.scrollWidth).toBe(PHONE.width);
});
