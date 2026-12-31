import type { Card, CardAction } from "@shared/cards";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { bodyDrawn, inCardBody, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A refusal reaches the card body that asked, also once its card has fully
 * left (primitives/predicted-changes.md, "Refused"). The ask: "card presses
 * show at once", without a refusal's reason ever being lost to it. The press
 * is wired into the live document once, over the frame's own `inf` bridge,
 * and counts in a variable only that document holds, so a rebuilt body can
 * neither press nor say the reason. The wiring stands in for a body's own
 * script, whose page this layer cannot load. The first mate's card is alone
 * on the stage, then a second one comes forward as it leaves; the answer is
 * held until the leaving drawing is gone.
 */

const TITLE = "Choose the survey's first harbour";
const NEXT = "Choose the winter crew";
const PRESS = "Use the north harbour";
const REASON = "The request could not be completed.";
const REPLY_REASON = "The reply could not be sent.";
const ACTIONS: CardAction[] = [{ id: "choose", label: "Choose" }];
const BODY = `<p>The survey boat leaves on the morning tide.</p>
  <button id="press">${PRESS}</button><p id="said"></p>`;

/** Holds `channel`'s newest answer until the test refuses it, as Electron hands a rejection on, or takes it. */
function hold(bridge: FakeBridge, channel: "inf:cards:act" | "inf:cards:reply", taken: unknown) {
  const held = { calls: 0, refuse: (_why: string) => {}, take: () => {} };
  bridge.answer(channel, () => {
    held.calls += 1;
    return new Promise<never>((resolve, reject) => {
      held.refuse = (why) =>
        reject(new Error(`Error invoking remote method '${channel}': Error: ${why}`));
      held.take = () => resolve(taken as never);
    });
  });
  return held;
}

const region = (title: string) => page.getByRole("region", { name: title, exact: true });
const leavingDrawing = () => document.querySelector('[data-stage-entry="outgoing"]');
const said = () => inCardBody(TITLE, () => document.getElementById("said")?.textContent ?? "");
/** Wires the body's button: each press asks the host, and a refusal is written with the press's number. */
const wireBody = () =>
  inCardBody(TITLE, () => {
    const { inf } = window as unknown as { inf: { action(id: string): Promise<void> } };
    let pressed = 0;
    (document.getElementById("press") as HTMLButtonElement).onclick = () => {
      pressed += 1;
      const press = pressed;
      inf.action("choose").catch((error: Error) => {
        (document.getElementById("said") as HTMLElement).textContent = `${press}: ${error.message}`;
      });
    };
  });
const pressInBody = () =>
  inCardBody(TITLE, () => (document.getElementById("press") as HTMLButtonElement).click());

const alerts = () =>
  [...document.querySelectorAll('[role="alert"]')]
    .filter((line) => line.checkVisibility({ visibilityProperty: true }))
    .map((line) => line.textContent);
const field = () => inShown("[data-card-reply] textarea") as HTMLTextAreaElement;

test("a card's own body says why its press was refused after the card had left, alone and behind the next card", async () => {
  const home = subscribed(await seededHome({ title: TITLE, body: BODY, actions: ACTIONS }));
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  const act = hold(bridge, "inf:cards:act", {});
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await wireBody();
  await stageAtRest();

  // Section: alone, the card has left for good before the refusal comes.
  await pressInBody();
  await expect.poll(() => act.calls).toBe(1);
  await expect.poll(leavingDrawing).toBeNull();
  expect(region(TITLE).query()).toBeNull();
  act.refuse(REASON);
  await expect.element(region(TITLE)).toBeVisible();
  await expect.poll(said).toBe(`1: ${REASON}`);
  await stageAtRest();
  expect(alerts()).toEqual([REASON]);

  // Section: the refusal's line gives way to a reply, whose own refusal then stands alone.
  const reply = hold(bridge, "inf:cards:reply", { cardId: "same-body", messages: [] });
  await userEvent.fill(field(), "Can you explain the other harbour?");
  await userEvent.click(field());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => reply.calls).toBe(1);
  expect(alerts()).toEqual([]);
  reply.refuse(REPLY_REASON);
  await expect.poll(alerts).toEqual([REPLY_REASON]);
  await userEvent.click(field());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => reply.calls).toBe(2);
  const reads = bridge.requests("inf:cards:list").length;
  reply.take();
  // The window reads its cards again once a reply has its answer, so a refusal would show by now.
  await expect.poll(() => bridge.requests("inf:cards:list").length).toBeGreaterThan(reads);
  expect(field().value).toBe("");
  expect(alerts()).toEqual([]);

  // Section: the next card comes forward, and the refused one still returns with the same body.
  const [first] = home["inf:cards:list"] as Card[];
  if (!first) throw new Error("The seeded home has no card");
  const next = { ...first, id: "next", title: NEXT, body: "<p>Two crews can go.</p>" };
  /** What the home holds from here on: a list read again must answer as the push did. */
  const homeHolds = (cards: Card[]) => {
    bridge.answer("inf:cards:list", cards);
    bridge.push("inf:cards", cards);
  };
  homeHolds([first, next]);
  await expect.element(page.getByRole("button", { name: "Next card", exact: true })).toBeVisible();
  await stageAtRest();
  await pressInBody();
  await expect.poll(() => act.calls).toBe(2);
  await expect.element(region(NEXT)).toBeVisible();
  await expect.poll(leavingDrawing).toBeNull();
  act.refuse(REASON);
  await expect.element(region(TITLE)).toBeVisible();
  await expect.poll(said).toBe(`2: ${REASON}`);

  // Section: a press that is made lets the body go.
  await stageAtRest();
  await pressInBody();
  await expect.poll(() => act.calls).toBe(3);
  act.take();
  homeHolds([next]);
  await expect.poll(() => document.querySelector('[data-stage-entry-id="same-body"]')).toBeNull();
});
