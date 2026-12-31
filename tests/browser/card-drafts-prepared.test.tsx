import type { CardAction } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, cardLeave, inCardBody, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Unsent picks follow you (INF-5446), on a card the stage prepared before it
 * is shown (INF-21585): "a page prepared off screen shows the newest draft
 * once it comes forward", and never sends what it opened with over it.
 * Against a real home holding two cards, another window answers the second
 * while its page waits behind the first.
 */

const READING = "The harbour note you are reading";
const HARBOUR = "Choose where the survey starts";
const CARD_ID = "harbour";
const ACTIONS: CardAction[] = [{ id: "go", label: "Start the survey", default: true }];
const BODY = `
  <fieldset><legend>Which harbour?</legend>
    <label><input type="radio" name="harbour" value="north"> North Basin</label>
    <label><input type="radio" name="harbour" value="south"> South Basin</label>
  </fieldset>
  <fieldset><legend>Which boat?</legend>
    <label><input type="radio" name="boat" value="skiff"> Skiff</label>
    <label><input type="radio" name="boat" value="launch"> Launch</label>
  </fieldset>
  <label><input id="tide" type="checkbox" name="tide" value="yes"> Keep the tide table</label>`;
const NORTH: FrameAnswer = {
  name: "harbour",
  values: ["north"],
  labels: ["North Basin"],
  changed: true,
};
const SOUTH: FrameAnswer = { ...NORTH, values: ["south"], labels: ["South Basin"] };
const LAUNCH: FrameAnswer = { name: "boat", values: ["launch"], labels: ["Launch"], changed: true };

const warmFrame = () =>
  document.querySelector<HTMLIFrameElement>('[data-card-layer] [data-stage-entry="warm"] iframe');

const picks = () =>
  inCardBody(HARBOUR, () =>
    [...document.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value),
  );

test("a card prepared off screen shows the picks another window made meanwhile, and sends none of its own over them", async () => {
  const home = subscribed(
    await seededHome({
      cards: [
        { id: "reading", title: READING, body: "<p>Close me.</p>", actions: [] },
        { id: CARD_ID, title: HARBOUR, body: BODY, actions: ACTIONS },
      ],
      drafted: CARD_ID,
      answers: [NORTH],
    }),
  );
  const saved = home["inf:cards:drafts"];
  if (!Array.isArray(saved) || !saved[0]) throw new Error("The seeded home read no draft");
  const drafts = draftStandIn(saved);
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:cards:draft", drafts.change);
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(READING);

  // Section: the second card's page is prepared, born with the draft as it stands.
  await expect.poll(() => warmFrame()?.title).toBe(`${HARBOUR} body`);
  await expect.poll(() => warmFrame()?.hasAttribute("data-frame-drawn")).toBe(true);

  // Section: another window moves one pick and makes another, then the card is shown.
  bridge.push("inf:cards:draft", drafts.elsewhere(CARD_ID, { answers: [SOUTH, LAUNCH] }));
  await userEvent.click(cardLeave());
  await expect.element(page.getByRole("region", { name: HARBOUR, exact: true })).toBeVisible();
  await stageAtRest();
  await expect.poll(picks).toEqual(["south", "launch"]);

  // Section: the captain's own pick goes alone; a pick the page took as its own would have gone with it.
  await inCardBody(HARBOUR, () => (document.getElementById("tide") as HTMLInputElement).click());
  const sent = () =>
    bridge
      .requests("inf:cards:draft")
      .flatMap(([, change]) => (change.answers ?? []).map((answer) => answer.name));
  await expect.poll(sent).toContain("tide");
  expect(sent()).toEqual(["tide"]);
  expect(bridge.unanswered).toEqual([]);
});
