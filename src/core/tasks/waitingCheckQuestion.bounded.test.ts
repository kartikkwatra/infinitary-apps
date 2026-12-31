/**
 * When a standing direction may approve a check (outside request #3225, and
 * docs/delivery-rigor.md, "Check approval"). The rule:
 *
 * - A direction approves a check unless a question about that same check
 *   waits on a card and the direction was heard no later than it went up.
 * - An approval a direction gave counts for the check's run while that
 *   direction stands as it was saved.
 *
 * Bound: a question that is missing, recorded but on no card, waiting, on a
 * card that offers it no longer, declined or approved with its yes taken
 * back; asked about the same check, the same check planned under another id,
 * or another check; on a card shown once, asked again under the same id,
 * moved to another card, or asked as a second request on a second card; with
 * the direction's words given at every moment around those, the moments
 * themselves included, and the direction named itself, saved then or later,
 * or through an override resting on it.
 */
import type { LiveValidation, ValidationScenario } from "@shared/liveValidation";
import { checkApproval, type ValidationAllowance } from "@shared/liveValidation";
import { expect, it } from "vitest";
import { ctx, head, scenario } from "../../../tests/helpers/keyboardCloseValidation";
import { decideValidation, recordValidation } from "./liveValidation";

const CHECK: ValidationScenario = {
  ...scenario,
  id: "own-account",
  action: "Sign in with your own GitHub account",
  resources: "Your GitHub sign-in",
  cost: "One sign-in",
};
const ASKED = {
  same: CHECK,
  renamed: { ...CHECK, id: "sign-in-again" },
  other: { ...CHECK, id: "own-meter", action: "Read your meter account", cost: "One read" },
} as const;
const QUESTIONS = ["none", "unbound", "waiting", "off-card", "declined", "taken-back"] as const;
const SHOWN = ["once", "again", "moved", "twice"] as const;
const REQUESTED_AT = 10;
const FIRST_SHOWN_AT = 20;
const SHOWN_AGAIN_AT = 30;
const NAMED_AT = 40;
const HEARD = [5, 10, 15, 20, 21, 25, 30, 31, 35];

const NAMED = ["at-once", "saved-later", "override"] as const;

type Case = {
  about: keyof typeof ASKED;
  question: (typeof QUESTIONS)[number];
  shown: (typeof SHOWN)[number];
  heard: number;
  named: (typeof NAMED)[number];
};
const CASES: Case[] = (Object.keys(ASKED) as (keyof typeof ASKED)[]).flatMap((about) =>
  QUESTIONS.flatMap((question) =>
    SHOWN.flatMap((shown) =>
      HEARD.flatMap((heard) => NAMED.map((named) => ({ about, question, shown, heard, named }))),
    ),
  ),
);

function asked({ about, question, shown }: Case): LiveValidation {
  const about_ = ASKED[about];
  let state = recordValidation(
    undefined,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "Prove it on the real account.",
      scenarios: about === "same" ? [CHECK] : [CHECK, about_],
    },
    ctx,
  );
  if (question === "none") return state;
  state = recordValidation(
    state,
    { kind: "request", request: { kind: "check", id: "ask", head, scenario: about_.id } },
    { ...ctx, at: REQUESTED_AT },
  );
  if (question === "unbound") return state;
  const show = (card: string, at: number, request = "ask") => {
    state = recordValidation(
      state,
      { kind: "decision", request, card, action: "approve" },
      { ...ctx, at, decision: { offer: `offer-${at}` } },
    );
  };
  show("card-first", FIRST_SHOWN_AT);
  if (shown === "again") show("card-first", SHOWN_AGAIN_AT);
  if (shown === "moved") show("card-second", SHOWN_AGAIN_AT);
  if (shown === "twice") {
    state = recordValidation(
      state,
      { kind: "request", request: { kind: "check", id: "ask-2", head, scenario: about_.id } },
      { ...ctx, at: SHOWN_AGAIN_AT },
    );
    show("card-second", SHOWN_AGAIN_AT, "ask-2");
  }
  if (question === "waiting" || question === "off-card") return state;
  const answer = (card: string, at: number) => {
    state = decideValidation(state, {
      card,
      offer: `offer-${at}`,
      action: question === "declined" ? "hold" : "approve",
      label: "Answered",
      head,
      // Before every direction, so the captain's own later no never decides a case.
      at: 1,
    });
  };
  if (shown === "once" || shown === "twice") answer("card-first", FIRST_SHOWN_AT);
  if (shown !== "once") answer(shown === "again" ? "card-first" : "card-second", SHOWN_AGAIN_AT);
  return state;
}

it("tries every question, card and moment", () => {
  expect(CASES).toHaveLength(3 * 6 * 4 * 9 * 3);
});

it("approves from a direction except one no newer than the waiting question", () => {
  for (const one of CASES) {
    const up = one.shown === "moved" || one.shown === "twice" ? SHOWN_AGAIN_AT : FIRST_SHOWN_AT;
    const refused = one.question === "waiting" && one.about !== "other" && one.heard <= up;
    const state = asked(one);
    const card = one.named === "override" ? "standing" : "d:d-accounts";
    const kept: ValidationAllowance & { words: string } = {
      card,
      words: "Use my account.",
      at: one.named === "at-once" ? one.heard : NAMED_AT - 1,
      heardAt: one.heard,
    };
    const name = () => {
      const named = recordValidation(
        state,
        {
          kind: "request",
          request: {
            kind: "check",
            id: "from-direction",
            head,
            scenario: CHECK.id,
            allowance: card,
          },
        },
        {
          ...ctx,
          at: NAMED_AT,
          allowances: [kept],
          asks: () => one.question !== "off-card",
        },
      );
      const counts = (allowance: ValidationAllowance) =>
        checkApproval(named, CHECK, [allowance])?.request.id === "from-direction";
      return counts(kept) && !counts({ ...kept, at: NAMED_AT + 1 }) ? "counts" : "does not count";
    };
    let answer: string | undefined;
    try {
      answer = name();
    } catch (error) {
      answer = String(error).includes("rests on words heard before that question went up")
        ? "refused"
        : String(error);
    }
    expect({ one, answer }).toEqual({ one, answer: refused ? "refused" : "counts" });
  }
});
