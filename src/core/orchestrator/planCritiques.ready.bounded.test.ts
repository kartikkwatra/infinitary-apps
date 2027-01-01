/**
 * Formal verification, bounded check. The captain's words on a plan card that
 * declared two parts and one question: "why this card's approve and build
 * button doesn't have the dropdown options? bug?" (docs/delivery-rigor.md,
 * "Critiquing a plan"; docs/task-graph.md, "Settings picked at approval"):
 *
 *   1. A card whose one default approves the parts it declares carries the
 *      settings menu on that default, and Critique, whether or not its
 *      planner declared that it asks a question.
 *   2. A design-only preview and a card with no parts never carry the menu,
 *      and one with no parts that asks a question carries no Critique either.
 *   3. No other button ever carries the menu, and a Critique press finds the
 *      plan on exactly the cards that offer Critique.
 *
 * Every combination of a task (planning, answering, reviewing, building, a
 * closed plan), parts or none, asking or not, design-only or not, and seven
 * sets of choices goes through the calls a card's emit makes. Which cards
 * should carry what is worked out below from the case alone. Whether the
 * default's words say approve is outside the bound: no check reads them.
 */

import { hasBuildMenu } from "@shared/buildMenu";
import { describe, expect, it } from "vitest";
import { GUARD, PRIVACY } from "../../../tests/helpers/planCards";
import type { TaskRecord } from "../storage/taskRecords";
import type { PlanCritique } from "../storage/taskRecordTypes";
import { keepPlanShown, withPlanCritique } from "./planCritiques";

const CARD = "card-plan";

const TASKS = {
  planning: { status: "active", shape: { kind: "plan", deliverable: "answer" } },
  answering: { status: "active", shape: { kind: "research", deliverable: "answer" } },
  reviewing: { status: "active", shape: { kind: "review", deliverable: "answer" } },
  building: { status: "active", shape: { kind: "implement", deliverable: "change" } },
  "a closed plan": { status: "done", shape: { kind: "plan", deliverable: "answer" } },
} as const;

const DEFER = { id: "defer", label: "Save and defer" };
const APPROVE = { id: "approve", label: "Approve and build", default: true };
const CHOICES = {
  approval: [DEFER, { id: "abandon", label: "Abandon", declines: true }, APPROVE],
  "no default": [DEFER, { id: "approve", label: "Approve and build" }],
  "two defaults": [{ ...DEFER, default: true }, APPROVE],
  "an effect": [DEFER, { ...APPROVE, effect: { kind: "settle", outcome: "discard" } }],
  "a review": [{ ...DEFER, care: "careful" }, APPROVE],
  "a snooze": [{ ...DEFER, until: "2027-01-04T17:00:00Z" }, APPROVE],
  none: [],
} as const;

type Case = {
  task: keyof typeof TASKS;
  parts: boolean;
  asking: boolean;
  designOnly: boolean;
  choices: keyof typeof CHOICES;
};

function* cases(): Generator<Case> {
  for (const task of Object.keys(TASKS) as Case["task"][])
    for (const choices of Object.keys(CHOICES) as Case["choices"][])
      for (const parts of [true, false])
        for (const asking of [true, false])
          for (const designOnly of [true, false])
            yield { task, parts, asking, designOnly, choices };
}

/** The card as its emit draws it, and the plan a Critique press would find. */
function emitted({ task, parts, asking, designOnly, choices }: Case) {
  let critique: PlanCritique | undefined;
  const tasks = {
    get: () =>
      ({ id: "planner", kind: "work", ...TASKS[task], delivery: { planCritique: critique } }) as
        | TaskRecord
        | undefined,
    delivery: {
      recordChangeEvidence: (_id: string, change: { planCritique: PlanCritique }) => {
        critique = change.planCritique;
      },
    },
  };
  const declared = {
    title: "Build the Gemini sign-in in two parts",
    body: "<p>Part 1 publishes the privacy page. Part 2 adds the guard.</p>",
    actions: CHOICES[choices],
    ...(parts ? { planParts: [PRIVACY, GUARD] } : {}),
    ...(asking ? { asking } : {}),
    ...(designOnly ? { designOnly } : {}),
  };
  const drawn = withPlanCritique(tasks as never, "planner", CARD, declared as never, {
    body: declared.body,
    actions: [...declared.actions] as never,
  }) as { actions: { id: string; builds?: true; critique?: true }[] };
  keepPlanShown(tasks as never, "planner", CARD, declared as never);
  return {
    menus: drawn.actions.filter(hasBuildMenu).map((action) => action.id),
    critique: drawn.actions.some((action) => action.critique),
    pressed: critique?.shown?.cardId,
  };
}

describe("what a plan card's buttons carry, for every card a planner can declare", () => {
  it("keeps the menu and Critique on an approval of parts that also answers a question, and nowhere they do not belong", () => {
    let checked = 0;
    const carried = { menu: 0, critique: 0 };
    for (const each of cases()) {
      const approves =
        (each.task === "planning" || each.task === "answering") &&
        each.choices === "approval" &&
        !each.designOnly;
      const menu = approves && each.parts;
      const critique = menu || (approves && each.task === "planning" && !each.asking);
      expect(emitted(each), JSON.stringify(each)).toEqual({
        menus: menu ? ["approve"] : [],
        critique,
        pressed: critique ? CARD : undefined,
      });
      checked += 1;
      carried.menu += Number(menu);
      carried.critique += Number(critique);
    }
    expect(checked).toBe(5 * 7 * 2 * 2 * 2);
    // Two tasks, asking or not; and the plan with no parts that asks nothing.
    expect(carried).toEqual({ menu: 4, critique: 5 });
  });
});
