import { type AllowKind, type AllowYes, allowButtonWords, allowMenu } from "@shared/allowMenu";
import type { Card, CardAction } from "@shared/cards";
import { said } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { CardChoiceUnavailableError } from "./cardActions";

/**
 * Formal verification, bounded check (INF-18859, the approved plan's machine
 * rule): "a press always gives the yes the button names, and never one the
 * current card does not offer."
 *
 * Every case up to the bound runs the window's reading of a card
 * (`allowMenu`, `allowButtonWords`) and the home's real press
 * (`CardActions.act`): each set of the three kinds once, task and always, with
 * no dim row, each of them as the card's start, nothing picked, any of the
 * three or one no card here offers, and between the pick and the press no
 * revision or a revision to each of those sets, pressed from the drawing
 * before it and from the one after it. The other six kinds, four yeses at once
 * and dim rows are outside the bound.
 * What the button should name and what should run come from the tables below.
 */

fakeCrewTimersEachTest();

const KINDS = ["once", "task", "always"] as const satisfies readonly AllowKind[];
type Kind = (typeof KINDS)[number];

const WORDS: Record<Kind, string> = {
  once: "Allow only this time",
  task: "Allow for this task",
  always: "Always allow",
};
const BUTTON: Record<Kind, AllowYes["button"]> = {
  once: said("allowButtonOnce"),
  task: said("secretsAllowTask"),
  always: said("secretsAllowAlways"),
};
/** The action each yes runs, named apart from its kind so that neither can stand in for the other. */
const RUNS: Record<Kind, string> = { once: "run-1", task: "run-2", always: "run-3" };

const SETS: Kind[][] = [
  ["once"],
  ["task"],
  ["always"],
  ["once", "task"],
  ["once", "always"],
  ["task", "always"],
  ["once", "task", "always"],
];
const PICKS: (AllowKind | null)[] = [null, ...KINDS, "place"];

type Offered = { kinds: Kind[]; start: Kind };
const OFFERS: Offered[] = SETS.flatMap((kinds) => kinds.map((start) => ({ kinds, start })));

const yes = (kind: Kind, start: Kind): CardAction => ({
  id: RUNS[kind],
  label: WORDS[kind],
  ...(kind === start ? { default: true } : {}),
  yes: {
    kind,
    row: said("allowRowAlways"),
    detail: said("secretsApprovalOnce"),
    button: BUTTON[kind],
    reach: [said("allowReachRun")],
  },
});

/** What a window's button names and would press, as its footer draws the card. */
function button(card: Card, picked: AllowKind | null): { words: string; action: string } {
  const menu = allowMenu(card.actions, picked);
  if (menu) return { words: allowButtonWords(menu.drawn), action: menu.drawn.id };
  const only = card.actions.find((action) => action.yes);
  if (!only) throw new Error("the card offers no yes");
  return { words: only.label, action: only.id };
}

describe("an Allow button's press", () => {
  it("gives the yes the button names and never one the current card does not offer", () => {
    const h = setup(fakeCrewmate());
    const { cards, cardActions } = h.supervisor;
    let presses = 0;
    let ran = 0;
    const raise = (id: string, { kinds, start }: Offered, revision: number) => {
      cards.hostCards.raiseHostCard({
        id,
        title: "Let “Label old issues” change octo/meterlab on GitHub?",
        meta: "the app",
        body: `<p>Revision ${revision}</p>`,
        actions: [
          { id: "deny", label: "Not now", declines: true },
          ...kinds.map((kind) => yes(kind, start)),
        ],
      });
      const card = cards.get(id);
      if (!card) throw new Error("the card did not go up");
      return card;
    };
    for (const before of OFFERS)
      for (const pick of PICKS)
        for (const [after, drawn] of [
          [undefined, "newest"] as const,
          ...OFFERS.flatMap((offer) => [[offer, "earlier"] as const, [offer, "newest"] as const]),
        ]) {
          const id = `allow-${++presses}`;
          const first = raise(id, before, 1);
          const current = after ? raise(id, after, 2) : first;
          const shown = drawn === "newest" ? current : first;
          const offered = drawn === "newest" ? (after ?? before) : before;
          const { words, action } = button(shown, pick);
          const where = `${before.kinds.join("+")} from ${before.start}, picked ${pick}, then ${after?.kinds.join("+") ?? "unchanged"}, pressed on the ${drawn} drawing`;

          const named = offered.kinds.find((kind) => kind === pick) ?? offered.start;
          expect(words, where).toBe(WORDS[named]);

          const press = () =>
            cardActions.act(id, action, "chrome", undefined, {
              id: `gesture-${id}`,
              lifecycleId: shown.lifecycleId,
              offerId: shown.offerId,
            });
          if (after && drawn === "earlier") {
            expect(press, where).toThrow(CardChoiceUnavailableError);
            expect(h.cardStore.chosenAction(id), where).toBeUndefined();
            continue;
          }
          press();
          ran += 1;
          expect(h.cardStore.chosenAction(id), where).toBe(RUNS[named]);
        }
    expect(presses).toBe(12 * 5 * 25);
    expect(ran).toBe(12 * 5 * 13);
  }, 120_000);
});
