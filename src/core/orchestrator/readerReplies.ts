import { attachmentWords } from "@shared/attachments";
import { cardAnswerLines, cardReplyText } from "@shared/cardAnswerLines";
import { type CardNote, pointedAtLines } from "@shared/cardNotes";
import type { Card, CardAnswer, CardMessage, ChoiceCarriedRecord } from "@shared/cards";
import {
  answersWithAuthorWordsMarked,
  notesWithAuthorWordsMarked,
  readerSavedAnswer,
  readerSavedLine,
  readerWroteCard,
  withReaderDataReminder,
} from "./readerData";

/**
 * A captain's reply under a card as every agent reads it (docs/agents-reach.md,
 * "An unsafe data reader"): their words, the Pointed at block for their notes,
 * then the settings the card sent. A reply under a card whose words a reader
 * wrote (`readerWroteCard`) carries those words beside theirs, so each
 * read here marks them; the record keeps the reply as typed, and the
 * person's screens show it so.
 */
export type CardReply = {
  text: string;
  notes?: CardNote[] | undefined;
  answers?: readonly CardAnswer[] | undefined;
};

export type ReplyOrigins = Parameters<typeof readerWroteCard>[0];
export type ReplyCard = Parameters<typeof readerWroteCard>[1];

/** Where a saved message was typed: its card and the line it was saved as (`AskRecord.typedUnder`). */
export type TypedUnder = { cardId: string; line: number };

/** The card a message was typed under and that line, each as the record keeps it; either may be gone. */
export type ReplyUnder = { card?: Card; message?: CardMessage };

export function replyUnder(
  cards: { get(id: string): Card | undefined; messageById(id: number): CardMessage | undefined },
  typed: TypedUnder,
): ReplyUnder {
  const card = cards.get(typed.cardId);
  const message = cards.messageById(typed.line);
  return {
    ...(card ? { card } : {}),
    ...(message?.cardId === typed.cardId ? { message } : {}),
  };
}

/**
 * A reader card's words inside a reply, marked as the card read marks them
 * (`readerSavedLine` under the card's key), so the same words read the same
 * in every read of the reply and of its card.
 */
export function replyMark(cardId: string): (words: string) => string {
  return (words) => readerSavedLine(`card:${cardId}`, words);
}

/** A card as what the captain sent on it quotes it, and whether a reader's words reach it (`readerWroteCard`). */
export type QuotedCard = { id: string; reader: boolean };

export function quotedCard(tasks: ReplyOrigins, card: ReplyCard): QuotedCard {
  return { id: card.id, reader: readerWroteCard(tasks, card) };
}

/** The card's own words in a line: marked when a reader's words reach it, else as written. */
export function quotedWords(card: QuotedCard): (words: string) => string {
  return card.reader ? replyMark(card.id) : (words) => words;
}

/** The captain's answers on the card, a line each, with its own words in them as `quotedWords` gives them. */
export function quotedAnswerLines(card: QuotedCard, answers: readonly CardAnswer[]): string[] {
  return cardAnswerLines(
    card.reader ? answersWithAuthorWordsMarked(answers, replyMark(card.id)) : answers,
  );
}

/** The captain's notes on the card as their Pointed at block, with its own words in them as `quotedWords` gives them. */
export function quotedNoteLines(card: QuotedCard, notes: readonly CardNote[]): string[] {
  return pointedAtLines(
    card.reader ? notesWithAuthorWordsMarked(notes, replyMark(card.id)) : [...notes],
  );
}

/**
 * What the captain's field sent with a choice besides its words, as every
 * agent reads it (`choice-attachments.md`): the files, the Pointed at block
 * for the notes and the pictures by name. This is the one writer of those
 * lines, and it takes the card the choice was made on, so the notes on a
 * reader's card are marked in each message, brief and history that holds
 * them. The caller ends its text or list with the one reminder.
 */
export function carriedLines(card: QuotedCard, carried: ChoiceCarriedRecord | undefined): string[] {
  if (!carried) return [];
  return [
    ...(carried.files ? [carried.files] : []),
    ...quotedNoteLines(card, carried.notes ?? []),
    ...(carried.pictures?.length ? [`[attached: ${attachmentWords(carried.pictures)}]`] : []),
  ];
}

/**
 * The reply with a reader card's words marked inline: each note's excerpt
 * and the line, question, heading, run card row or page it sits in, and the
 * labels and proposals in the settings (`notesWithAuthorWordsMarked`,
 * `answersWithAuthorWordsMarked`). The caller ends its text or list with the
 * one reminder (`withReaderDataReminder`). Any other card's reply is as typed.
 */
export function servedReplyLine(tasks: ReplyOrigins, card: ReplyCard, reply: CardReply): string {
  if (!readerWroteCard(tasks, card)) return cardReplyText(reply.text, reply.notes, reply.answers);
  return markedReply(reply, replyMark(card.id));
}

/** The reply as one text an agent reads, ending with the reminder when it marks any words. */
export function servedReply(tasks: ReplyOrigins, card: ReplyCard, reply: CardReply): string {
  return withReaderDataReminder(servedReplyLine(tasks, card, reply));
}

function markedReply(reply: CardReply, mark: (words: string) => string): string {
  return cardReplyText(
    reply.text,
    reply.notes && notesWithAuthorWordsMarked(reply.notes, mark),
    reply.answers && answersWithAuthorWordsMarked(reply.answers, mark),
  );
}

/**
 * A saved message typed under a card, as the first mate first received it
 * (`cardReplyText`), served with the card's words marked when a reader's words
 * reach that card: written again from the card's thread line, the captain's
 * words as written and the reminder after it. A message that no longer reads
 * as written from that line, or whose card or line the record no longer
 * holds, is marked whole: the card's words in it can no longer be told from
 * theirs. Undefined when the card is one no reader's words reach.
 */
export function servedTypedReply(
  tasks: ReplyOrigins,
  typed: TypedUnder,
  saved: string,
  under: ReplyUnder,
): { text: string; mark: (words: string) => string } | undefined {
  const { card, message } = under;
  if (card && !readerWroteCard(tasks, card)) return undefined;
  const mark = replyMark(typed.cardId);
  const text = (message && writtenAgain(saved, message, mark)) ?? mark(saved);
  return { text: withReaderDataReminder(text), mark };
}

/**
 * A list's start of a saved message typed under a card: between the card's
 * marks whole when the message's own read marks any of its words (`served`,
 * from `servedTypedReply`, differs from the saved words), since a cut can
 * split a mark; the whole read, one call away, marks only the card's words.
 */
export function servedReplyStart(
  ask: { text: string; typedUnder?: TypedUnder | undefined },
  served: string | undefined,
  start: string,
): string {
  if (!ask.typedUnder || served === undefined || served === ask.text) return start;
  return readerSavedAnswer(`card:${ask.typedUnder.cardId}`, start);
}

/**
 * The saved message with the card's words marked, or undefined when it does
 * not read as `cardReplyText` writes it from its thread line. The captain's
 * part is what stands before the notes and settings that line names.
 */
function writtenAgain(
  saved: string,
  message: Pick<CardMessage, "notes" | "answers">,
  mark: (words: string) => string,
): string | undefined {
  const { notes, answers } = message;
  const tail = cardReplyText("", notes, answers).trim();
  const typed = !tail ? saved : saved === tail ? "" : beforeTail(saved, tail);
  if (typed === undefined || cardReplyText(typed, notes, answers).trim() !== saved)
    return undefined;
  return markedReply({ text: typed, notes, answers }, mark).trim();
}

function beforeTail(saved: string, tail: string): string | undefined {
  return saved.endsWith(`\n${tail}`) ? saved.slice(0, -(tail.length + 1)) : undefined;
}
