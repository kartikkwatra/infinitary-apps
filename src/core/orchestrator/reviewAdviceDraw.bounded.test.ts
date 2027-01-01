/**
 * The rule the approved plan sets for a finding card's Advice block: it "says
 * agrees only when every finding is true, every pick is the recommended
 * option and no option is new", and what it says the reviewer did is what the
 * card now shows. A bounded check on the real drawing: every verdict on one
 * question (three findings; the recommended option, another or a new one
 * picked; a new option offered or not) against every card its reviewer could
 * leave (each option or none recommended, the new option added under its id,
 * under another value, recommended or not, or left out, the question
 * withdrawn), asked in radios,
 * in a menu and with the card's buttons, with the reviewer yet to answer,
 * answering and told on a later version than was read; then every pair of
 * such questions on one card, over the cards that differ to the rule. What
 * the block may say is worked out here from the case alone.
 */

import * as m from "@shared/i18n/messages.generated";
import { type AdvisedQuestion, CARD_CHOICE_QUESTION } from "@shared/reviewAdvice";
import { describe, expect, it } from "vitest";
import type { ReviewAdviceRun } from "../storage/taskRecordTypes";
import { askedQuestions, drawnWithAdvice, recommendedPicksOf } from "./reviewAdviceDraw";

const MODEL = "Grok 5 Heavy";
const LISTED = {
  "daily-line": "Leave the line on the daily card",
  "own-card": "Give it a card of its own",
  both: "Keep the line and add a card",
} as const;
const NEW = { id: "reply-only", label: "Say it in the thread", size: "small" };
/** The value a reviewer gives the adviser's new option when they do not use its id. */
const OWN_VALUE = "thread";

type Verdict = { correct: "yes" | "partly" | "no"; pick: string; offers: boolean };
/** The question as its reviewer leaves it; `withdrawn` takes it off. */
type Now = { recommended?: string; added: "no" | "its-id" | "own-value" } | "withdrawn";
type Shape = "radios" | "menu" | "buttons";
type Heard = "not-answered" | "answered" | "read-earlier";
type Case = { verdict: Verdict; now: Now };

const THEN = "daily-line";
const VERDICTS: Verdict[] = (["yes", "partly", "no"] as const).flatMap((correct) => [
  { correct, pick: THEN, offers: false },
  { correct, pick: THEN, offers: true },
  { correct, pick: "own-card", offers: false },
  { correct, pick: "own-card", offers: true },
  { correct, pick: NEW.id, offers: true },
]);
const CARDS: Now[] = [
  ...(["no", "its-id", "own-value"] as const).flatMap((added) =>
    [THEN, "own-card", "both", undefined].map((recommended) => ({
      added,
      ...(recommended ? { recommended } : {}),
    })),
  ),
  { added: "its-id", recommended: NEW.id },
  { added: "own-value", recommended: OWN_VALUE },
  "withdrawn",
];
/** One card for each way the rule can go. */
const PAIR_CARDS: Now[] = [
  { added: "no", recommended: THEN },
  { added: "no", recommended: "own-card" },
  { added: "its-id", recommended: NEW.id },
  { added: "own-value", recommended: THEN },
  { added: "own-value", recommended: OWN_VALUE },
  "withdrawn",
];

type Option = { value: string; label: string; recommended: boolean };

function optionsOf(now: Exclude<Now, "withdrawn">, offered: boolean): Option[] {
  const values = [
    ...Object.entries(LISTED),
    ...(offered && now.added === "its-id" ? [[NEW.id, NEW.label] as const] : []),
    ...(offered && now.added === "own-value" ? [[OWN_VALUE, NEW.label] as const] : []),
  ];
  return values.map(([value, label]) => ({
    value,
    label,
    recommended: value === now.recommended,
  }));
}

function questionMarkup(name: string, options: Option[], shape: Shape): string {
  const mark = (option: Option) => (option.recommended ? " data-inf-recommended" : "");
  if (shape === "menu")
    return `<label>Where should it say so? <select name="${name}">${options
      .map((option) => `<option value="${option.value}"${mark(option)}>${option.label}</option>`)
      .join("")}</select></label>`;
  return `<fieldset><legend>Where should it say so?</legend>${options
    .map(
      (option) =>
        `<label><input type="radio" name="${name}" value="${option.value}" required${mark(option)}> ${option.label}</label>`,
    )
    .join("")}</fieldset>`;
}

type Card = {
  title: string;
  body: string;
  actions: { id: string; label: string; default?: boolean }[];
};

/** The card with these questions, as its reviewer writes it; one that asks nothing is a note. */
function cardOf(questions: (Option[] | undefined)[], shape: Shape): Card {
  const asked = questions.flatMap((options, at) => (options ? [{ options, name: `q${at}` }] : []));
  const [only] = asked;
  return {
    title: "The daily card counts a line twice",
    body: `<p>What was found.</p>${
      shape === "buttons"
        ? ""
        : asked.map(({ options, name }) => questionMarkup(name, options, shape)).join("")
    }`,
    actions: !only
      ? []
      : shape === "buttons"
        ? only.options.map(({ value, label, recommended }) => ({
            id: value,
            label,
            ...(recommended ? { default: true } : {}),
          }))
        : [{ id: "send", label: "Send my choice", default: true }],
  };
}

function drawn(cases: Case[], shape: Shape, heard: Heard): string {
  const then = cardOf(
    cases.map(() => optionsOf({ added: "no", recommended: THEN }, false)),
    shape,
  );
  const asked = askedQuestions(then);
  const run: ReviewAdviceRun = {
    reviewerId: "review",
    version: "v1",
    state: "done",
    model: MODEL,
    recommended: recommendedPicksOf(asked),
    asked,
    questions: cases.map(
      ({ verdict }, at): AdvisedQuestion => ({
        question: shape === "buttons" ? CARD_CHOICE_QUESTION : `q${at}`,
        correct: verdict.correct,
        evidence: "src/daily.ts:88 adds the line for each card.",
        pick: verdict.pick,
        new_options: verdict.offers ? [NEW] : [],
        why: "The line is where people look first.",
      }),
    ),
    at: 1,
    ...(heard === "not-answered"
      ? {}
      : { toldAt: 2, toldVersion: heard === "read-earlier" ? "v2" : "v1" }),
  };
  const card = cardOf(
    cases.map(({ verdict, now }) =>
      now === "withdrawn" ? undefined : optionsOf(now, verdict.offers),
    ),
    shape,
  );
  return drawnWithAdvice(card, { cardId: "card-1", version: "v3", run }, false).body;
}

const textOf = (markup: string) => markup.replace(/<[^>]+>/g, "");

/** What the block says: its state, its headline, each row and the sentences under them, in the app's words. */
function said(body: string) {
  const block = /<section [^>]*data-state="(\w+)"[^>]*>([\s\S]*?)<\/section>/.exec(body);
  if (!block) throw new Error("the card shows no Advice block");
  const [, state, inner = ""] = block;
  const headline = textOf(/<div data-inf-outcome-head>([\s\S]*?)<\/div>/.exec(inner)?.[1] ?? "");
  const rows = [...inner.matchAll(/<dd>([\s\S]*?)<\/dd>/g)].map(([, row = ""]) => row);
  const facts = textOf(/<p class="inf-muted">([\s\S]*?)<\/p>/.exec(inner)?.[1] ?? "");
  return { state, headline, rows, facts };
}

const agrees = ({ verdict, now }: Case) =>
  verdict.correct === "yes" &&
  verdict.pick === THEN &&
  !verdict.offers &&
  now !== "withdrawn" &&
  now.recommended === THEN;

/** What a headline or row may say the reviewer did, with whether this case's card shows it. */
function claims({ verdict, now }: Case, heard: Heard): [words: string, holds: boolean][] {
  const answered = heard !== "not-answered";
  const up = now === "withdrawn" ? undefined : now;
  return [
    ["the recommendation moved to it", up?.recommended === verdict.pick && verdict.pick !== THEN],
    ["the reviewer kept its own", answered && up?.recommended === THEN && verdict.pick !== THEN],
    ["now on this card", verdict.offers && up?.added === "its-id"],
    ["the reviewer left it out", answered && verdict.offers && up?.added === "no"],
    ["the reviewer withdrew it", answered && verdict.correct === "no" && !up],
    ["the reviewer kept the question", answered && verdict.correct === "no" && up !== undefined],
  ];
}

/** What a sentence under the rows may say of the card, with whether this case's card shows it. */
function factClaims({ verdict, now }: Case, heard: Heard): [words: string, holds: boolean][] {
  const answered = heard !== "not-answered";
  const up = now === "withdrawn" ? undefined : now;
  const added = verdict.offers && up ? up.added : "no";
  const recommended = up && optionsOf(up, verdict.offers).find((each) => each.recommended)?.value;
  const toPick =
    recommended === verdict.pick || (recommended === OWN_VALUE && verdict.pick === NEW.id);
  const same = up !== undefined && added === "no" && recommended === THEN;
  // Before the reviewer heard the advice, nothing they added can be its option.
  const lacked = verdict.offers && up && added !== "its-id" && !(answered && added === "own-value");
  return [
    [m.cardAdviserFindingYes(), verdict.correct === "yes"],
    [m.cardAdviserFindingPartly(), verdict.correct === "partly"],
    [m.cardAdviserOptionsChanged(), added !== "no"],
    [m.cardAdviserOptionsSame(), up !== undefined && added === "no"],
    [m.cardAdviserNothingMoved(), same],
    [m.cardAdviserTextChanged(), same],
    [m.cardAdviserRecommendationSame(), recommended === THEN],
    [m.cardAdviserRecommendationToPick(), recommended !== THEN && toPick],
    [
      m.cardAdviserRecommendationElsewhere(),
      recommended !== undefined && recommended !== THEN && !toPick,
    ],
    [m.cardAdviserRecommendationGone(), up !== undefined && recommended === undefined],
    [m.cardAdviserQuestionGone(), !up],
    [m.cardAdviserNewByReply(), Boolean(lacked)],
  ];
}

const HEARD: Heard[] = ["not-answered", "answered", "read-earlier"];

describe("what a finding card's Advice block says its adviser concluded", () => {
  it("says agrees, and what the reviewer did, only as one question's verdict and card have it", () => {
    let checked = 0;
    for (const shape of ["radios", "menu", "buttons"] as const)
      for (const heard of HEARD)
        for (const verdict of VERDICTS)
          for (const now of CARDS) {
            const each = { verdict, now };
            const at = JSON.stringify({ shape, heard, ...each });
            const { state, headline, facts } = said(drawn([each], shape, heard));
            expect(state, at).toBe(agrees(each) ? "ok" : "warn");
            expect(headline === m.cardAdviserAgrees({ model: MODEL }), at).toBe(agrees(each));
            expect(/\bagrees\b/i.test(headline), at).toBe(agrees(each));
            for (const [words, holds] of claims(each, heard))
              if (headline.includes(words)) expect(holds, `${words}: ${at}`).toBe(true);
            for (const [words, holds] of factClaims(each, heard))
              if (facts.includes(words)) expect(holds, `${words}: ${at}`).toBe(true);
            checked += 1;
          }
    expect(checked).toBe(3 * 3 * 15 * 15);
  });

  it("says agrees on every question only when each one does, and marks no other question so", () => {
    const cases = VERDICTS.flatMap((verdict) => PAIR_CARDS.map((now) => ({ verdict, now })));
    let checked = 0;
    for (const first of cases)
      for (const second of cases) {
        const pair = [first, second];
        const at = JSON.stringify(pair);
        const { state, headline, rows, facts } = said(drawn(pair, "radios", "answered"));
        const all = pair.every(agrees);
        expect(state, at).toBe(all ? "ok" : "warn");
        expect(headline === m.cardAdviserAgreesAll({ model: MODEL, questions: "2" }), at).toBe(all);
        expect(/\bagrees\b/i.test(headline), at).toBe(all);
        expect(
          rows.map((row) => textOf(row).includes(m.cardAdviserRowAgrees())),
          at,
        ).toEqual(pair.map(agrees));
        for (const [index, each] of pair.entries())
          for (const [words, holds] of claims(each, "answered"))
            if (rows[index]?.includes(words)) expect(holds, `${words}: ${at}`).toBe(true);
        const byReply = m.cardAdviserNewByReply();
        const lacked = pair.some((each) =>
          factClaims(each, "answered").some(([words, holds]) => words === byReply && holds),
        );
        expect(facts.includes(byReply), at).toBe(lacked);
        checked += 1;
      }
    expect(checked).toBe(90 * 90);
  });
});
