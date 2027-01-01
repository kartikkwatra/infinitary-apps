import {
  REVIEW_ADVICE_BRIEF_OPENING,
  REVIEW_ADVICE_FOLD,
  REVIEW_ADVICE_OPENING,
} from "../../../src/core/orchestrator/reviewAdviceWords";
import type { AdvisedQuestion, ReviewAdviceVerdict } from "../../../src/shared/reviewAdvice";
import type { Scenario } from "../mockProvider";
import { answering } from "../providerRequest";
import { liveReviewAnswer, MOCK_REVIEW_ASK_CARD, REVIEW_BRIEF_MARKER } from "./reviewedTier";

/**
 * Advice on a reviewer's Review finding card. A journey names it before
 * `reviewedTier`, whose builder, reviewer and finding card it reads: the
 * adviser the Advise press starts reports `REVIEW_ADVICE_VERDICT`, and the
 * reviewer, told the advice once, revises the same card and folds what it did.
 * Press words in `REVIEW_ADVICE_STATES` choose another verdict and answer, so
 * one card can come back in each state its Advice block has.
 */

/** The adviser's typed verdict: the finding holds only in part, and a smaller option is missing. */
const REVIEW_ADVICE_VERDICT: ReviewAdviceVerdict = {
  verdict: "advised",
  questions: [
    {
      question: "later-copy",
      correct: "partly",
      evidence: "src/meter.ts:40 says Later only until the first reading.",
      pick: "dash",
      new_options: [{ id: "dash", label: "Show a dash until the first reading", size: "one line" }],
      why: "A dash says nothing is read yet and needs no new word.",
    },
  ],
  blocked_reason: "",
};
export const REVIEW_ADVICE_NEW_OPTION = "Show a dash until the first reading";
export const REVIEW_ADVICE_WHY = "A dash says nothing is read yet and needs no new word.";
/** Press words that keep the adviser's step open on the model, so the advice runs on. */
export const REVIEW_ADVICE_HOLD_WORDS = "Take your time with the empty meter";
/** Press words that make the adviser report blocked, advice that did not run. */
export const REVIEW_ADVICE_BLOCK_WORDS = "Read the card alone";
export const REVIEW_ADVICE_BLOCKED_REASON = "the card names no file to read";
/** The person's reply under the card that has its reviewer pass the rest, which closes the review. */
export const REVIEW_ADVICE_PASS_WORDS = "Nothing else to fix, pass the review.";
export const REVIEW_ADVICE_PASS_ANSWER = "Passing it; this question stays with you.";

/** What the reviewer question says of an Advise press (`src/core/orchestrator/reviewerChoice.ts`). */
const REVIEWER_QUESTION = "review_started: the person pressed the Advise button";

const revisedBody = MOCK_REVIEW_ASK_CARD.body
  .replace(' value="change" data-inf-recommended', ' value="change"')
  .replace(
    "</label><p>The reviewer picks Nothing yet, because you retired Later.</p>",
    `</label><label><input type="radio" name="later-copy" value="dash" data-inf-recommended> ${REVIEW_ADVICE_NEW_OPTION}, one line</label><p>The reviewer now picks the dash, because it needs no new word.</p>`,
  )
  .concat(
    `<details><summary>${REVIEW_ADVICE_FOLD}</summary><ul><li>Added the dash and moved the recommendation to it.</li></ul></details>`,
  );

const QUESTION = "later-copy";
const did = (words: string) =>
  `<details><summary>${REVIEW_ADVICE_FOLD}</summary><p>${words}</p></details>`;
const agreed = (question: string, pick: string): AdvisedQuestion => ({
  question,
  correct: "yes",
  evidence: "src/meter.ts:40 says Later for a meter with no reading.",
  pick,
  new_options: [],
  why: REVIEW_ADVICE_WHY,
});
/** The card with Keep recommended in Change's place. */
const keepRecommended = MOCK_REVIEW_ASK_CARD.body
  .replace(' value="change" data-inf-recommended', ' value="change"')
  .replace(' value="keep"', ' value="keep" data-inf-recommended');
const UNIT_QUESTION =
  "<fieldset data-inf-options-only><legend>Should the meter name its unit? Worth fixing</legend>" +
  '<label><input type="radio" name="unit" value="yes" data-inf-recommended> Name the unit</label>' +
  '<label><input type="radio" name="unit" value="no" data-inf-current> Leave the bare number</label>' +
  "</fieldset>";

/**
 * The adviser's verdict and the reviewer's answer for press words that name
 * a state. In this order each revision asks what the next verdict reads, and
 * `pickMoved` and `withdrawn` also read the card as it first comes up.
 */
export const REVIEW_ADVICE_STATES = {
  agrees: {
    words: "Is Nothing yet the right word?",
    questions: [agreed(QUESTION, "change")],
    card: { body: `${MOCK_REVIEW_ASK_CARD.body}${did("Nothing to change.")}` },
  },
  kept: {
    words: "Does anyone read the word?",
    questions: [agreed(QUESTION, "keep")],
    card: { body: `${MOCK_REVIEW_ASK_CARD.body}${did("Kept my pick: you retired Later.")}` },
  },
  leftOut: {
    words: "Could it say less?",
    questions: [
      {
        ...agreed(QUESTION, "change"),
        new_options: [{ id: "blank", label: "Leave the meter blank", size: "one line" }],
      },
    ],
    card: { body: `${MOCK_REVIEW_ASK_CARD.body}${did("Left it out: blank reads as broken.")}` },
  },
  wrongKept: {
    words: "Is Later really retired?",
    questions: [{ ...agreed(QUESTION, "change"), correct: "no" }],
    card: {
      body: `${MOCK_REVIEW_ASK_CARD.body}${UNIT_QUESTION}${did("Kept the question: your words retire Later.")}`,
    },
  },
  several: {
    words: "Weigh both questions",
    questions: [agreed(QUESTION, "keep"), agreed("unit", "yes")],
    card: { body: `${keepRecommended}${UNIT_QUESTION}${did("Moved my pick on the copy.")}` },
  },
  pickMoved: {
    words: "Which word would you keep?",
    questions: [agreed(QUESTION, "keep")],
    card: { body: `${keepRecommended}${did("Moved my pick to the copy you have.")}` },
  },
  partlySame: {
    words: "How much of it holds?",
    questions: [{ ...agreed(QUESTION, "keep"), correct: "partly" }],
    card: { body: `${keepRecommended}${did("Said it holds only until the first reading.")}` },
  },
  withdrawn: {
    words: "Can an empty meter happen at all?",
    questions: [{ ...agreed(QUESTION, "keep"), correct: "no" }],
    card: {
      body: `<p>An empty meter never shows, so the finding is withdrawn.</p>${did("Withdrew it.")}`,
      actions: [],
      asking: false,
    },
  },
} satisfies Record<
  string,
  { words: string; questions: AdvisedQuestion[]; card: Partial<typeof MOCK_REVIEW_ASK_CARD> }
>;

/** The words this press sent, since a brief also carries the thread, which names each earlier press's. */
const pressWords = (body: string): string =>
  body.split("sent with the Advise press, verbatim:")[1]?.slice(0, 80) ?? "";

const stateAskedIn = (text: string) =>
  Object.values(REVIEW_ADVICE_STATES).find(({ words }) => text.includes(words));

export const reviewAdvice: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream) return undefined;
    // The reviewer question a press with words asks carries the builder's title,
    // whose marker `reviewedTier` would take for the builder's own turn.
    if (body.includes(REVIEWER_QUESTION)) return { text: "usual" };
    if (body.includes(REVIEW_ADVICE_BRIEF_OPENING)) {
      if (hasToolResults) return { text: "done" };
      if (body.includes(REVIEW_ADVICE_HOLD_WORDS)) return { held: true };
      const result: ReviewAdviceVerdict = body.includes(REVIEW_ADVICE_BLOCK_WORDS)
        ? { verdict: "blocked", questions: [], blocked_reason: REVIEW_ADVICE_BLOCKED_REASON }
        : {
            ...REVIEW_ADVICE_VERDICT,
            questions: (stateAskedIn(pressWords(body)) ?? REVIEW_ADVICE_VERDICT).questions,
          };
      return { calls: [{ name: "report", args: { text: "Advised on the finding.", result } }] };
    }
    if (!body.includes(REVIEW_BRIEF_MARKER)) return undefined;
    if (latestUserTail.includes(REVIEW_ADVICE_OPENING)) {
      if (hasToolResults) return { text: "done" };
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              ...MOCK_REVIEW_ASK_CARD,
              body: revisedBody,
              ...stateAskedIn(latestUserTail)?.card,
            },
          },
          { name: "report", args: { text: "Revised the card with what I did with the advice." } },
        ],
      };
    }
    if (latestUserTail.includes(REVIEW_ADVICE_PASS_WORDS)) {
      const pass = liveReviewAnswer(body, hasToolResults);
      if (!("calls" in pass) || !pass.calls) return pass;
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              ...MOCK_REVIEW_ASK_CARD,
              reply: REVIEW_ADVICE_PASS_ANSWER,
              ...answering(latestUserTail),
            },
          },
          ...pass.calls,
        ],
      };
    }
    return undefined;
  };
