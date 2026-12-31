import { escapeHtml } from "@shared/cardBodyMarkup";
import { DECLINE_ACTION_ID } from "@shared/cardLeave";
import { questionForms } from "@shared/cardQuestions";
import type { MessageName } from "@shared/i18n/messages.generated";
import * as m from "@shared/i18n/messages.generated";
import { type Said, said, saidMark } from "@shared/i18n/said";
import { ADVICE_BLOCK, ADVICE_LINE } from "@shared/quietRevision";
import { CARD_CHOICE_QUESTION, REVIEW_ADVICE_ACTION } from "@shared/reviewAdvice";
import type { ReviewAdvice, ReviewAdviceRun } from "../storage/taskRecordTypes";
import {
  asSentence,
  type OutcomeBlock,
  type OutcomeRow,
  outcomeBlock,
  outcomeRows,
  quotedWords,
  shownReason,
} from "./outcomeBlock";
import { type AdviceLead, adviceOutcome, type QuestionOutcome } from "./reviewAdviceOutcome";
import { secondReadOffer, unfinishedFact } from "./secondReads";

/**
 * One question a finding card asks, with the options its answer can name.
 * `main` is a label without its muted hint, such as an option's size, kept
 * where it differs; `writeIn` says the question takes an answer in words.
 */
export type AskedQuestion = {
  name: string;
  label: string;
  main?: string;
  options: { value: string; label: string; main?: string; recommended: boolean }[];
  writeIn?: true;
};

const mainOf = (label: string, main: string | undefined): { main?: string } =>
  main !== undefined && main !== label ? { main } : {};

/**
 * What a finding card asks: each question in its body by its control name,
 * or, when the body asks none, the card's own choices as one question. A
 * note asks nothing.
 */
export function askedQuestions(card: {
  title: string;
  body: string;
  actions: readonly { id: string; label?: string; default?: boolean; advise?: true }[];
}): AskedQuestion[] {
  const mains = questionForms(card.body, { words: "main" });
  const asked = questionForms(card.body).flatMap(({ name, label, options, writeIn }, at) => {
    if (options.length === 0) return [];
    const main = mains[at];
    return [
      {
        name,
        label,
        ...mainOf(label, main?.label),
        options: options.map((option, each) => ({
          ...option,
          ...mainOf(option.label, main?.options[each]?.label),
        })),
        ...(writeIn ? { writeIn: true as const } : {}),
      },
    ];
  });
  if (asked.length > 0) return asked;
  const choices = card.actions.filter(
    (action) => !action.advise && action.id !== DECLINE_ACTION_ID,
  );
  if (choices.length === 0) return [];
  return [
    {
      name: CARD_CHOICE_QUESTION,
      label: card.title,
      options: choices.map((action) => ({
        value: action.id,
        label: action.label ?? action.id,
        recommended: action.default === true,
      })),
    },
  ];
}

/** The option each question recommends, by control name; a question that marks none has no entry. */
export function recommendedPicksOf(asked: readonly AskedQuestion[]): Record<string, string> {
  return Object.fromEntries(
    asked.flatMap(({ name, options }) => {
      const marked = options.find((option) => option.recommended);
      return marked ? [[name, marked.value]] : [];
    }),
  );
}

/**
 * The Advise action a finding card offers, by its advice as it stands: none
 * while advice runs or once it is done on this very version; Advise again
 * once finished advice read an earlier one.
 */
export function adviseActionFor(
  run: ReviewAdviceRun | undefined,
  version: string,
): { id: string; label: string; advise: true } | undefined {
  const offer = secondReadOffer(run, version);
  if (!offer) return undefined;
  return {
    id: REVIEW_ADVICE_ACTION,
    label: offer === "again" ? m.cardReviewAdviceAgain() : m.cardReviewAdvice(),
    advise: true,
  };
}

/** Each lead's words by what the reviewer did: a card with one question, then one of several questions' rows. */
const HEADLINES = {
  wrong: {
    followed: "cardAdviserWrongWithdrawn",
    kept: "cardAdviserWrongKept",
    unsaid: "cardAdviserWrong",
  },
  "option-picked": {
    followed: "cardAdviserOptionAdded",
    kept: "cardAdviserOptionLeftOut",
    unsaid: "cardAdviserOption",
  },
  pick: {
    followed: "cardAdviserPickMoved",
    kept: "cardAdviserPickKept",
    unsaid: "cardAdviserPick",
  },
  partly: {
    followed: "cardAdviserPartlySame",
    kept: "cardAdviserPartly",
    unsaid: "cardAdviserPartly",
  },
  option: {
    followed: "cardAdviserOptionAdded",
    kept: "cardAdviserOptionLeftOut",
    unsaid: "cardAdviserOption",
  },
} as const satisfies Partial<Record<AdviceLead, Record<string, MessageName>>>;

const FINDING_ROWS = {
  wrong: {
    followed: "cardAdviserRowWrongWithdrawn",
    kept: "cardAdviserRowWrongKept",
    unsaid: "cardAdviserRowWrong",
  },
  partly: {
    followed: "cardAdviserRowPartlySame",
    kept: "cardAdviserRowPartly",
    unsaid: "cardAdviserRowPartly",
  },
} as const satisfies Partial<Record<AdviceLead, Record<string, MessageName>>>;

const NEW_OPTION_ROW = {
  followed: "cardAdviserRowOptionAdded",
  kept: "cardAdviserRowOptionLeftOut",
  unsaid: "cardAdviserRowOption",
} as const satisfies Record<string, MessageName>;

const PICK_ROW = {
  followed: "cardAdviserRowPickMoved",
  kept: "cardAdviserRowPickKept",
  unsaid: "cardAdviserRowPick",
} as const satisfies Record<string, MessageName>;

/** The app's words where a verdict names no model. */
const by = (run: ReviewAdviceRun): { model: string } => ({ model: run.model ?? "" });

/** An option in the words a person sees: as the card has it now, had it at the press, or the adviser named it. */
function optionWords(outcome: QuestionOutcome, value: string): string {
  const listed = [outcome.now, outcome.atPress].flatMap(
    (question) => question?.options.filter((option) => option.value === value) ?? [],
  )[0];
  return (
    listed?.main ??
    listed?.label ??
    outcome.entry?.new_options.find((option) => option.id === value)?.label ??
    value
  );
}

/** The new option a row or a headline names: its pick when that is new, else the first it offers. */
function namedOption({ entry }: QuestionOutcome): string {
  const offered = entry?.new_options.map((option) => option.id) ?? [];
  return entry && !offered.includes(entry.pick) ? (offered[0] ?? entry.pick) : (entry?.pick ?? "");
}

function headlineOf(outcome: QuestionOutcome, run: ReviewAdviceRun): Said {
  const { lead, answer } = outcome;
  if (lead === "agrees") return said("cardAdviserAgrees", by(run));
  if (lead === "before") return said("cardAdviserBefore", by(run));
  if (lead === "unread") return said("cardAdviserRowUnread");
  if (lead === "pick" && outcome.recommendedThen === undefined && answer !== "followed")
    return said("cardAdviserPickOnly", by(run));
  return said(HEADLINES[lead][answer], by(run));
}

function rowWordsOf(outcome: QuestionOutcome): Said {
  const { lead, answer, entry } = outcome;
  if (lead === "agrees") return said("cardAdviserRowAgrees");
  if (lead === "before") return said("cardAdviserRowBefore");
  if (lead === "unread") return said("cardAdviserRowUnread");
  if (lead === "pick")
    return said(PICK_ROW[answer], { option: optionWords(outcome, entry?.pick ?? "") });
  if (lead === "option" || lead === "option-picked")
    return said(NEW_OPTION_ROW[answer], { option: optionWords(outcome, namedOption(outcome)) });
  return said(FINDING_ROWS[lead][answer]);
}

/** The pick, and what it is to be weighed against: the recommendation it moved from or the one kept, and each other new option. */
function pickRows(outcome: QuestionOutcome): OutcomeRow[] {
  const { entry, lead, answer, recommendation, recommendedThen, recommendedNow } = outcome;
  if (!entry || (lead === "wrong" && answer === "followed")) return [];
  const words = (value: string): string => escapeHtml(optionWords(outcome, value));
  const rows: OutcomeRow[] = [{ name: said("cardAdviserItsPick"), words: words(entry.pick) }];
  const moved = ["moved-to-pick", "moved-elsewhere", "moved"].includes(recommendation);
  if (moved && recommendedThen !== undefined)
    rows.push({ name: said("cardAdviserWasRecommended"), words: words(recommendedThen) });
  if (
    recommendedNow !== undefined &&
    recommendedNow !== entry.pick &&
    (lead === "pick" || recommendation !== "same")
  )
    rows.push({ name: said("cardAdviserRecommended"), words: words(recommendedNow) });
  for (const { id, label, size } of entry.new_options) {
    if (id === entry.pick) continue;
    const hint = size.trim() ? ` <span class="inf-muted">${escapeHtml(size.trim())}</span>` : "";
    rows.push({
      name: said("cardAdviserNewOption"),
      words: `${escapeHtml(label)}${hint}`,
    });
  }
  return rows;
}

const FINDING_WORDS = {
  yes: "cardAdviserFindingYes",
  partly: "cardAdviserFindingPartly",
} as const;

/** What the reviewer's answer changed of the question the advice was about, each as far as its facts reach. */
function changeFacts(outcome: QuestionOutcome): Said[] {
  const { lead, answer, options, recommendation, added, removed } = outcome;
  if (removed)
    return lead === "wrong" && answer === "followed" ? [] : [said("cardAdviserQuestionGone")];
  if (!outcome.now) return [];
  if (answer === "kept" && (lead === "option" || lead === "option-picked")) return [];
  if (recommendation === "same" && options === "same" && added.length === 0) {
    const sameWords = outcome.atPress?.label === outcome.now.label;
    return [
      said(lead === "agrees" && sameWords ? "cardAdviserTextChanged" : "cardAdviserNothingMoved"),
    ];
  }
  const optionsFact =
    options === "changed"
      ? [said("cardAdviserOptionsChanged")]
      : options === "same" && added.length === 0
        ? [said("cardAdviserOptionsSame")]
        : [];
  if (recommendation === "moved-to-pick" && lead === "pick") return optionsFact;
  const moved = {
    same: "cardAdviserRecommendationSame",
    "moved-to-pick": "cardAdviserRecommendationToPick",
    "moved-elsewhere": "cardAdviserRecommendationElsewhere",
    moved: undefined,
    gone: "cardAdviserRecommendationGone",
    unknown: undefined,
  } as const;
  const key = moved[recommendation];
  return [...optionsFact, ...(key ? [said(key)] : [])];
}

/** How to choose a new option the card does not have; nothing once the card asks the question no more. */
function writeInFact(outcomes: readonly QuestionOutcome[]): Said[] {
  const lacking = outcomes.filter(({ now, missing }) => now && missing.length > 0);
  if (lacking.length === 0) return [];
  if (lacking.some(({ now }) => !now?.writeIn)) return [said("cardAdviserNewByReply")];
  const [only] = outcomes;
  return outcomes.length === 1 &&
    only?.entry?.new_options.length === 1 &&
    only.lead === "option-picked"
    ? [said("cardAdviserThisWriteIn")]
    : [said("cardAdviserNewWriteIn")];
}

/** The most questions the block lists before those the adviser agreed on fold. */
const QUESTIONS_SHOWN = 3;

function evidenceOf(entry: QuestionOutcome["entry"]): string[] {
  return (entry?.evidence ?? "")
    .split(/\n\s*\n/)
    .filter((part) => part.trim())
    .map((part) => `<p>${quotedWords(part)}</p>`);
}

type ShownCard = { asks: boolean; version: string; reviewerClosed: boolean };

function finishedBlock(
  run: ReviewAdviceRun,
  asked: readonly AskedQuestion[],
  card: ShownCard,
): OutcomeBlock | undefined {
  const outcome = adviceOutcome(run, card.version, asked);
  if (!outcome) return undefined;
  const { questions, answered, readEarlier } = outcome;
  const [first] = questions;
  if (!first) return undefined;
  const single = questions.length === 1;
  const agrees = questions.every(({ lead }) => lead === "agrees");
  const differs = questions.filter(({ lead }) => !["agrees", "before", "unread"].includes(lead));
  const read = questions.filter(({ lead }) => lead !== "unread");
  const of = { ...by(run), questions: String(questions.length) };
  const headline = single
    ? headlineOf(first, run)
    : agrees
      ? said("cardAdviserAgreesAll", of)
      : differs.length > 0
        ? said("cardAdviserDiffers", { ...of, differs: String(differs.length) })
        : read.length < questions.length
          ? said("cardAdviserAnswers", { ...of, answers: String(read.length) })
          : said("cardAdviserBefore", by(run));

  // A question is named by its place on the card now; one taken off, by its own words.
  const place = (each: QuestionOutcome): Said => {
    const at = asked.findIndex((question) => question.name === each.name);
    return at < 0
      ? said("cardAdviserQuestionOff")
      : said("cardAdviserQuestion", { place: String(at + 1) });
  };
  const rowOf = (each: QuestionOutcome): OutcomeRow => {
    const words = saidMark(rowWordsOf(each));
    const label = each.atPress?.main ?? each.atPress?.label ?? "";
    const { shown } = shownReason(each.entry?.why ?? "");
    return {
      name: place(each),
      words: each.now || !label ? words : `${escapeHtml(label)}<br>${words}`,
      ...(each.lead !== "agrees" && shown ? { reason: shown } : {}),
    };
  };
  const order = (each: QuestionOutcome): number => (each.lead === "agrees" ? 1 : 0);
  const listed =
    questions.length > QUESTIONS_SHOWN
      ? [...questions].sort((a, b) => order(a) - order(b))
      : questions;
  const open = listed.filter((each, at) => at < QUESTIONS_SHOWN || each.lead !== "agrees");
  const folded = listed.filter((each) => !open.includes(each));

  const reason = single ? shownReason(first.entry?.why ?? "") : undefined;
  const parts = single
    ? [...(reason?.rest ? [`<p>${quotedWords(reason.rest)}</p>`] : []), ...evidenceOf(first.entry)]
    : [
        outcomeRows(folded.map(rowOf)),
        ...questions.flatMap((each) => {
          const why = shownReason(each.entry?.why ?? "");
          const more = each.lead === "agrees" ? why.shown && `${why.shown} ${why.rest}` : why.rest;
          const checked = [
            ...(more ? [`<p>${quotedWords(more)}</p>`] : []),
            ...evidenceOf(each.entry),
          ];
          return checked.length > 0
            ? [saidMark(place(each), "p", "data-inf-outcome-part"), ...checked]
            : [];
        }),
      ].filter(Boolean);
  const whole = single ? !reason?.rest : questions.every(({ entry }) => !entry?.why.trim());

  const truth = questions.every(({ entry }) => entry?.correct === "yes")
    ? [said(single ? "cardAdviserFindingYes" : "cardAdviserFindingsYes")]
    : single && first.entry?.correct === "partly" && first.lead !== "partly"
      ? [said(FINDING_WORDS.partly)]
      : [];
  const facts = [
    ...truth,
    ...(answered && single ? changeFacts(first) : []),
    ...writeInFact(questions),
    ...(answered && !card.asks ? [said("cardAdviserNothingWaits")] : []),
    ...(readEarlier ? [said("cardAdviserEarlier")] : []),
    ...(answered
      ? []
      : card.reviewerClosed
        ? [said("cardAdviserClosed")]
        : readEarlier
          ? []
          : [said("cardAdviserUnchanged")]),
  ];
  return {
    state: agrees ? "ok" : "warn",
    headline,
    rows: single ? pickRows(first) : open.map(rowOf),
    ...(reason?.shown ? { reason: reason.shown } : {}),
    facts,
    fold: {
      summary: said(whole ? "cardAdviserChecked" : "cardAdviserWhyChecked"),
      parts,
    },
  };
}

/** What advice with no verdict says: who is reading, or why it did not run. */
const unfinishedWords = (run: ReviewAdviceRun): Parameters<typeof unfinishedFact>[1] => ({
  running: (facts) => said("cardAdviserRunning", facts),
  starting: said("cardAdviserStarting"),
  noModel: said("cardAdviserNoModel"),
  picked: (facts) => said("cardAdviserPickedMiss", facts),
  stopped: run.model ? said("cardAdviserStoppedOn", by(run)) : said("cardAdviserStopped"),
  blocked: ({ reason }) => said("cardAdviserBlocked", { reason: asSentence(reason) }),
  failed: said("cardAdviserFailed"),
});

function unfinishedBlock(run: ReviewAdviceRun, card: ShownCard): OutcomeBlock | undefined {
  const fact = unfinishedFact(run, unfinishedWords(run));
  if (!fact) return undefined;
  if (run.state === "running")
    return {
      state: "running",
      headline: fact,
      rows: [],
      facts: [said("cardAdviserAnswerStops")],
    };
  return {
    state: "warn",
    headline: said("cardAdviserNotRun"),
    rows: [],
    facts: [
      fact,
      ...(run.version === card.version ? [said("cardAdviserNothingChanged")] : []),
      ...(card.asks ? [said("cardAdviserPressAgain")] : []),
    ],
  };
}

/**
 * Which options the frame tags (`frameTagScript.ts`): the adviser's pick, and
 * what the card recommended before that moved. The words ride a template,
 * which no reader of the card's copy takes for its words.
 */
function optionTags(outcomes: readonly QuestionOutcome[]): string {
  const tag = (name: string, value: string, kind: "pick" | "was", words: Said): string =>
    saidMark(
      words,
      "span",
      // i18n-exempt: attributes the frame reads, never shown
      `data-inf-advice-tag="${kind}" data-question="${escapeHtml(name)}" data-value="${escapeHtml(value)}"`,
    );
  const tags = outcomes.flatMap(({ name, entry, now, recommendedThen, recommendation }) => {
    if (!entry || !now || name === CARD_CHOICE_QUESTION) return [];
    const has = (value: string) => now.options.some((option) => option.value === value);
    const was = recommendation !== "same" ? recommendedThen : undefined;
    return [
      ...(was !== undefined && has(was)
        ? [tag(name, was, "was", said("cardAdviserWasRecommended"))]
        : []),
      ...(has(entry.pick) ? [tag(name, entry.pick, "pick", said("cardAdviserAdvisersPick"))] : []),
    ];
  });
  return tags.length > 0 ? `<template data-inf-advice-tags>${tags.join("")}</template>` : "";
}

/** A finding card's Advice block, in the app's words; empty while no advice was asked for. */
export function adviceBlock(
  run: ReviewAdviceRun | undefined,
  asked: readonly AskedQuestion[],
  card: ShownCard,
): string {
  if (!run) return "";
  const block = unfinishedBlock(run, card) ?? finishedBlock(run, asked, card);
  if (!block) return "";
  const outcomes = adviceOutcome(run, card.version, asked)?.questions ?? [];
  return outcomeBlock(
    block,
    // i18n-exempt: attributes naming the block, never shown
    'class="inf-review-advice-block" data-inf-review-advice-block',
    optionTags(outcomes),
  );
}

/**
 * A finding card with its Advise button and, above everything the reviewer
 * wrote, its Advice block, as the record has them; what the host drew before
 * goes first. A card that asks nothing any more keeps the block and offers
 * no Advise.
 */
export function drawnWithAdvice<
  C extends {
    title: string;
    body: string;
    actions: { id: string; label?: string; default?: boolean; advise?: true }[];
  },
>(card: C, advice: ReviewAdvice, reviewerClosed: boolean): C {
  const { run, version } = advice;
  const authored = card.body.replace(ADVICE_BLOCK, "").replace(ADVICE_LINE, "");
  const own = card.actions.filter((action) => !action.advise);
  const asked = askedQuestions({ ...card, body: authored, actions: own });
  const advise = own.length > 0 ? adviseActionFor(run, version) : undefined;
  return {
    ...card,
    body: `${adviceBlock(run, asked, { asks: own.length > 0, version, reviewerClosed })}${authored}`,
    // Last, so the footer draws it left of the default and ⌘2 presses it.
    actions: advise ? [...own, advise] : own,
  };
}
