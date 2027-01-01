import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The default and Chat share the card's last line (INF-9039's approved plan:
 * "the default and Chat together on the last line"). A default too long for
 * that line breaks its own words between them and keeps Chat beside it; only
 * a default with a menu leaves Chat the line below (./allow-menu.test.tsx).
 */

const TITLE = "Choose what happens to the older sign-in page";
const LABEL = "Keep the older sign-in page until the spring release";
const PHONE = { width: 393, height: 852 };

test("a long default without a menu keeps Chat on its line inside a phone's card", async () => {
  const home = subscribed(await seededHome({ title: TITLE, label: LABEL }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  await page.viewport(PHONE.width, PHONE.height);
  await expect
    .element(page.getByRole("tab", { name: m.phoneTabHome(), exact: true }))
    .toBeVisible();
  bridge.push("inf:cards", home["inf:cards:list"] as Card[]);
  await document.fonts.ready;
  await stageAtRest();

  const footer = inShown("[data-card-actions]");
  const kept = inShown("[data-card-action-default]");
  const [row, choice, chat] = [footer, kept, inShown("[data-card-chat]")].map((part) =>
    part.getBoundingClientRect(),
  ) as [DOMRect, DOMRect, DOMRect];
  const { paddingLeft, paddingRight } = getComputedStyle(footer);
  expect(kept.textContent).toContain(LABEL);
  expect(chat.left, "Chat follows the default").toBeGreaterThanOrEqual(choice.right);
  expect(chat.top, "Chat starts on the default's line").toBeLessThan(choice.bottom);
  expect(chat.right).toBeLessThanOrEqual(row.right - Number.parseFloat(paddingRight) + 1);
  expect(choice.left).toBeGreaterThanOrEqual(row.left + Number.parseFloat(paddingLeft) - 1);
  expect(kept.scrollWidth, "the label stays inside its button").toBeLessThanOrEqual(
    kept.clientWidth,
  );
});
