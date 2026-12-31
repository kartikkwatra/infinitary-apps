import * as m from "@shared/i18n/messages.generated";
import type { RequiredAction } from "@shared/requiredActions";
import { describe, expect, it } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const PURCHASE: RequiredAction = {
  id: "workers-paid",
  target: "the Cloudflare dashboard",
  title: "Upgrade the account to Workers Paid",
  consequence: "The worker stays on the free plan's request limit.",
  instructions: ["Open Workers & Pages, then Plans.", "Choose Workers Paid and pay."],
  criterion: "The account's plan reads Workers Paid.",
  prerequisites: [],
  completion: { kind: "manual", label: "I upgraded it" },
  site: "dash.cloudflare.com",
};

function stepCard() {
  const h = setup(fakeCrewmate());
  seedTask(h.tasks, { id: "plan-source", title: "Host the site", status: "completed" });
  h.tasks.delivery.declareRequiredActions(
    "plan-source",
    { cardId: "card-plan", offerId: "offer-plan", actions: [PURCHASE] },
    true,
  );
  const step = h.tasks.listOpen().find((task) => task.delivery?.captainAction);
  if (!step) throw new Error("The step filed no task");
  h.supervisor.cards.presentRequiredAction(step.id);
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === step.id);
  if (!card) throw new Error("The step put up no card");
  const putOff = () =>
    h.tasks
      .timeline(step.id)
      .map((event) => event.text)
      .filter((text) => text === m.taskNoteStepPutOffNothing());
  return { h, step, card, putOff };
}

// The put-off line tells the person they pressed Not now, so a step card's
// other choices, which re-offer the step, must not write it.
describe("a step card's put-off line", () => {
  it.each([
    ["It failed", "failed"],
    ["Do it in the crew's browser", "crew-browser"],
  ])("%s re-offers the step and writes no put-off line", (_label, action) => {
    const { h, step, card, putOff } = stepCard();
    h.supervisor.cardActions.act(card.id, action, "chrome");
    expect(putOff()).toEqual([]);
    expect(h.tasks.get(step.id)?.delivery?.captainAction?.state).toBe("ready");
    expect(h.supervisor.cards.snapshot().some((entry) => entry.id === card.id)).toBe(true);
  });

  it("Not now writes it once, after another choice was pressed first", () => {
    const { h, step, card, putOff } = stepCard();
    h.supervisor.cardActions.act(card.id, "failed", "chrome");
    h.supervisor.cardActions.act(card.id, "defer", "chrome");
    expect(putOff()).toEqual([m.taskNoteStepPutOffNothing()]);
    expect(h.tasks.get(step.id)?.delivery?.captainAction?.state).toBe("deferred");
  });
});
