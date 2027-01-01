import type { Card } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { type CardChoiceQuestion, cardChoiceQuestions, sameChoiceQuestion } from "../pi/cardLint";
import type { BroughtPick, CarriedDrafts } from "./cardDrafts";

/** The picks a new card starts with, and the ended card they were left on. */
export type CarriedFrom = { from: string; picks: BroughtPick[] };

/** What `find` read: what the new card takes, and whether an ended card of its own id was among the matches. */
export type Carried = { take?: CarriedFrom; own?: true };

/**
 * A repeated question starts with the captain's earlier picks
 * (docs/card-authoring.md, "A question asked again"): a new decision card
 * takes the picks left unsent on the one ended card of the same author and
 * task that asked the same question, by control name and exact option
 * values. Two ended cards that both hold one bring nothing over, since
 * nothing says which the captain meant.
 *
 * Its author is never told: what is brought over lives in the drafts alone
 * (`CardDrafts.giveBack`), which no agent reads.
 */
export class CarriedPicks {
  constructor(
    private readonly ended: { values(): Iterable<Card> },
    private readonly drafts: CarriedDrafts | undefined,
    /** Whether the captain has seen this opening of a card. */
    private readonly seen: (card: Card) => boolean,
  ) {}

  /** What a new card would start with, which is nothing when no ended card, or more than one, matches. */
  find(card: Card): Carried {
    const { drafts } = this;
    if (!drafts || !card.taskId || card.actions.length === 0 || card.author === "host") return {};
    const left = [...this.ended.values()].filter(
      (ended) => ended.author === card.author && ended.taskId === card.taskId,
    );
    if (left.length === 0) return {};
    const asked = cardChoiceQuestions(card.body);
    if (asked.length === 0) return {};
    const matches = left.flatMap((ended): CarriedFrom[] => {
      const unsent = drafts.unsentPicks(ended.id);
      if (unsent.length === 0) return [];
      const before = cardChoiceQuestions(ended.body);
      const picks = unsent.flatMap((answer): BroughtPick[] => {
        const question = asked.find(
          (one) =>
            one.name === answer.name && before.some((other) => sameChoiceQuestion(one, other)),
        );
        const given = question && answerIn(question, answer);
        return question && given ? [{ answer: given, options: question.values }] : [];
      });
      return picks.length > 0 ? [{ from: ended.id, picks }] : [];
    });
    const [only] = matches;
    return {
      ...(only && matches.length === 1 ? { take: only } : {}),
      ...(matches.some(({ from }) => from === card.id) ? { own: true } : {}),
    };
  }

  /** A new card that is up takes what `find` read for it. */
  give(card: Card, { take }: Carried): void {
    if (!take) return;
    const answers = take.picks.map(({ answer }) => answer);
    this.drafts?.giveBack(card.id, card.lifecycleId, { answers }, take);
  }

  /**
   * A crewmate's card written off the stage, in the write that opens it. One opened under an ended
   * card's own id ends that card and its draft here, so when that draft matched, what the card
   * starts with is decided now: `arrive`, reading later, would find one match where there were two.
   */
  open(card: Card, found: Carried): void {
    if (!found.own) return;
    if (found.take?.from === card.id) this.give(card, found);
    this.drafts?.decide(card.id);
  }

  /** A card first reaches the stage, perhaps rewritten since `open`: whether what it starts with is decided. */
  arrive(card: Card): boolean {
    this.keepMatching(card);
    return this.drafts?.wasDecided(card.id) ?? false;
  }

  /** A card on the stage now shows a rewrite. One the captain has seen keeps its picks, as any revision does. */
  revised(card: Card): void {
    if (!this.seen(card)) this.keepMatching(card);
  }

  /** The picks brought over stay only where the card still asks their question. */
  private keepMatching(card: Card): void {
    let asked: CardChoiceQuestion[] | undefined;
    this.drafts?.keepBrought(card.id, card.lifecycleId, ({ answer, options }) => {
      asked ??= cardChoiceQuestions(card.body);
      const before = { name: answer.name, values: [...options] };
      return asked.some(
        (question) => sameChoiceQuestion(question, before) && answerIn(question, answer),
      );
    });
  }
}

/**
 * The pick as the new card's question holds it, under its option labels:
 * undefined for one that picks nothing, or that this question's controls
 * cannot hold - several values in a single choice, or an answer in the
 * captain's own words where it offers no row for one.
 */
function answerIn(question: CardChoiceQuestion, answer: FrameAnswer): FrameAnswer | undefined {
  const { name, values, written } = answer;
  if (values.length === 0 && written === undefined) return undefined;
  if (written !== undefined && !question.writeIn) return undefined;
  if (!question.several && values.length + (written === undefined ? 0 : 1) > 1) return undefined;
  const at = values.map((value) => question.values.indexOf(value));
  if (at.includes(-1)) return undefined;
  return {
    name,
    values,
    ...(values.length > 0 ? { labels: at.map((index) => question.labels[index] ?? "") } : {}),
    changed: true,
    ...(written === undefined ? {} : { written }),
  };
}
