import { type AdvisedQuestion, CARD_CHOICE_QUESTION } from "@shared/reviewAdvice";
import type { ReviewAdviceRun } from "../storage/taskRecordTypes";
import type { AskedQuestion } from "./reviewAdviceDraw";

/**
 * What an adviser concluded on each question of a finding card and what
 * became of it, worked out from typed facts alone: the kept verdict, and the
 * options and recommendations at the press against those on the card now.
 * Nothing here reads what a reviewer wrote. Where a fact was not kept, as on
 * a run from before the press kept its options, no claim is made about it.
 */

/** What leads a question that has several of these, first to last. */
export type AdviceLead =
  | "wrong"
  | "option-picked"
  | "pick"
  | "partly"
  | "option"
  /** It picked what the card recommended, which the card recommends no more. */
  | "before"
  | "agrees"
  /** The verdict leaves the question out. */
  | "unread";

/** What the reviewer did about the lead, said only once they answered. */
export type AdviceAnswer = "followed" | "kept" | "unsaid";

export type AdviceRecommendation =
  | "same"
  | "moved-to-pick"
  | "moved-elsewhere"
  /** To an option that may be its new one, under a value of the reviewer's own. */
  | "moved"
  | "gone"
  | "unknown";

export type QuestionOutcome = {
  name: string;
  lead: AdviceLead;
  answer: AdviceAnswer;
  entry?: AdvisedQuestion;
  /** The question at the press and on the card now. */
  atPress?: AskedQuestion;
  now?: AskedQuestion;
  /** The option's value each recommended, at the press and now. */
  recommendedThen?: string;
  recommendedNow?: string;
  recommendation: AdviceRecommendation;
  /** Whether the options the card had at the press are the ones it has now, its adviser's new ones aside. */
  options: "same" | "changed" | "unknown";
  /** The new options the card now has, by id. */
  added: string[];
  /** The new options the card does not have under any value, by id. */
  missing: string[];
  /** The question was on the card at the press and no longer is. */
  removed: boolean;
};

export type AdviceOutcome = {
  questions: QuestionOutcome[];
  /** The reviewer heard the advice and has revised the card since. */
  answered: boolean;
  /** The card changed between what the adviser read and what the reviewer was told on. */
  readEarlier: boolean;
};

const recommendedOf = (question: AskedQuestion | undefined): string | undefined =>
  question?.options.find((option) => option.recommended)?.value;

const optionKey = ({ value, label }: { value: string; label: string }): string =>
  JSON.stringify([value, label]);

function sameOptions(then: AskedQuestion, now: AskedQuestion, added: readonly string[]): boolean {
  const before = then.options.map(optionKey).sort();
  const after = now.options
    .filter((option) => !added.includes(option.value))
    .map(optionKey)
    .sort();
  return JSON.stringify(before) === JSON.stringify(after);
}

function outcomeOf(
  name: string,
  entry: AdvisedQuestion | undefined,
  run: ReviewAdviceRun,
  asked: readonly AskedQuestion[],
  answered: boolean,
): QuestionOutcome {
  const then = run.asked?.find((question) => question.name === name);
  const now = asked.find((question) => question.name === name);
  const recommendedThen = run.recommended[name];
  const recommendedNow = recommendedOf(now);
  // A card that asked with its buttons and now asks in its body still asks.
  const removed =
    !now &&
    (then !== undefined || recommendedThen !== undefined) &&
    (name !== CARD_CHOICE_QUESTION || asked.length === 0);
  const listedThen = (value: string) => then?.options.some((option) => option.value === value);
  const newIds = (entry?.new_options ?? [])
    .map((option) => option.id)
    .filter((id) => !listedThen(id));
  const added = newIds.filter((id) => now?.options.some((option) => option.value === id));
  const options = then && now ? (sameOptions(then, now, added) ? "same" : "changed") : "unknown";
  // A reviewer who added an option under a value of their own may have added
  // the adviser's, so only a card whose options are accounted for lacks it.
  const absent = newIds.filter((id) => !added.includes(id));
  const missing = answered && options !== "same" ? [] : absent;
  const mayBePick =
    entry !== undefined &&
    absent.includes(entry.pick) &&
    !missing.includes(entry.pick) &&
    !listedThen(recommendedNow ?? "");
  const recommendation: AdviceRecommendation = !now
    ? "unknown"
    : recommendedNow === recommendedThen
      ? "same"
      : recommendedNow === undefined
        ? "gone"
        : recommendedNow === entry?.pick
          ? "moved-to-pick"
          : mayBePick
            ? "moved"
            : "moved-elsewhere";
  const facts = {
    name,
    ...(entry ? { entry } : {}),
    ...(then ? { atPress: then } : {}),
    ...(now ? { now } : {}),
    ...(recommendedThen !== undefined ? { recommendedThen } : {}),
    ...(recommendedNow !== undefined ? { recommendedNow } : {}),
    recommendation,
    options,
    added,
    missing,
    removed,
  } as const;
  if (!entry) return { ...facts, lead: "unread", answer: "unsaid" };
  if (entry.correct === "no")
    return {
      ...facts,
      lead: "wrong",
      answer: !answered ? "unsaid" : removed ? "followed" : now ? "kept" : "unsaid",
    };
  const optionAnswer = (ids: readonly string[]): AdviceAnswer =>
    ids.every((id) => added.includes(id))
      ? "followed"
      : answered && ids.every((id) => missing.includes(id))
        ? "kept"
        : "unsaid";
  if (newIds.includes(entry.pick))
    return { ...facts, lead: "option-picked", answer: optionAnswer([entry.pick]) };
  if (entry.pick !== recommendedThen)
    return {
      ...facts,
      lead: "pick",
      answer:
        recommendation === "moved-to-pick"
          ? "followed"
          : answered && recommendation === "same" && recommendedThen !== undefined
            ? "kept"
            : "unsaid",
    };
  if (entry.correct === "partly")
    return {
      ...facts,
      lead: "partly",
      answer: recommendedNow === entry.pick ? "followed" : "unsaid",
    };
  if (entry.new_options.length > 0)
    return { ...facts, lead: "option", answer: optionAnswer(newIds) };
  return {
    ...facts,
    lead: recommendedNow === entry.pick ? "agrees" : "before",
    answer: "unsaid",
  };
}

/**
 * Every question of finished advice against the card now, in the order the
 * card asked them, with each one the verdict left out; undefined when the
 * advice has no verdict to show.
 */
export function adviceOutcome(
  run: ReviewAdviceRun | undefined,
  version: string,
  asked: readonly AskedQuestion[],
): AdviceOutcome | undefined {
  if (run?.state !== "done" || !run.questions?.length) return undefined;
  const { questions } = run;
  const toldVersion = run.toldVersion ?? run.version;
  const answered = run.toldAt !== undefined && version !== toldVersion;
  const order = (run.asked ?? asked).map((question) => question.name);
  const known = order.flatMap((name): { name: string; entry: AdvisedQuestion | undefined }[] => {
    const entries = questions.filter((entry) => entry.question === name);
    if (entries.length > 0) return entries.map((entry) => ({ name, entry }));
    return run.asked ? [{ name, entry: undefined }] : [];
  });
  const other = questions
    .filter((entry) => !order.includes(entry.question))
    .map((entry) => ({ name: entry.question, entry }));
  return {
    questions: [...known, ...other].map(({ name, entry }) =>
      outcomeOf(name, entry, run, asked, answered),
    ),
    answered,
    readEarlier: run.version !== (run.toldAt === undefined ? version : toldVersion),
  };
}
