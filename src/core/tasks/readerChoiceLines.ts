import { englishOf, said } from "@shared/i18n/said";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import type { TimelineEntry } from "@shared/timeline";
import {
  readerSavedAnswer,
  readerSavedLine,
  readerWroteCard,
  withReaderDataReminder,
} from "../orchestrator/readerData";
import { CHOICE_LINE, ORIGIN_CARD_KEY, UNSAID_CHOICE_OPENING } from "../storage/choiceLine";
import type { TaskEvent } from "../storage/taskEventStore";
import { savedSaid } from "./taskFeed";
import { ORIGIN_NOTE_KEY, savedOriginOf } from "./taskOrigin";
import type { TaskTimeline, TimelineRecord } from "./taskTimeline";

type ChoiceTasks = {
  get(id: string): { shape?: { unsafe_data_reader?: boolean } | null } | undefined;
  eventsOfKinds(id: string, kinds: readonly TaskEvent["kind"][]): TaskEvent[];
};

type Cards = Pick<TaskTimeline, "card">;

/** What a choice's line quotes: the card's title and the button's label, and whose they are when it says. */
type Quoted = { cardId?: string; words?: { choice: string; card: string } };

const wordsOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** The choice a "Filed from your choice" line quotes, on the task filed from it or a copy Start again made. */
function quotedChoice(event: TaskEvent): Quoted | undefined {
  if (event.kind !== "note") return undefined;
  const cardOf = (id: unknown) => (typeof id === "string" && id ? { cardId: id } : {});
  const origin = savedOriginOf(event);
  if (origin?.kind === "chose")
    return {
      ...cardOf(origin.cardId),
      words: { choice: origin.choice, card: wordsOf(origin.card) },
    };
  const fact = savedSaid(event.data?.said);
  if (fact?.m === CHOICE_LINE)
    return {
      ...cardOf(event.data?.[ORIGIN_CARD_KEY]),
      words: { choice: wordsOf(fact.a?.choice), card: wordsOf(fact.a?.card) },
    };
  return !fact && !origin && event.text.startsWith(UNSAID_CHOICE_OPENING) ? {} : undefined;
}

/**
 * Whose words a card's are where a line quotes them: marked under the card's
 * key, as a read of the card marks them, when a reader's words reach it
 * (`readerWroteCard`), and when the line names no card the record still
 * holds, since nothing then says they are not a reader's. Undefined for any
 * other card, whose words read as written.
 */
function readerFence(
  cardId: string | undefined,
  taskId: string,
  tasks: ChoiceTasks,
  cards: Cards,
): string | undefined {
  const card = cardId === undefined ? undefined : cards.card(cardId);
  if (card && !readerWroteCard(tasks, card)) return undefined;
  return cardId === undefined ? `task:${taskId}` : `card:${cardId}`;
}

/**
 * The line and saved origin of work filed from the captain's choice, as an
 * agent reads them: on a reader's card, the button's label and the card's
 * title between marks, what the captain wrote with the click as written. A
 * line that no longer reads as written from those words is marked whole.
 */
function servedChoice(
  event: TaskEvent,
  tasks: ChoiceTasks,
  cards: Cards,
): { event: TaskEvent; fence: string } | undefined {
  const quoted = quotedChoice(event);
  const fence = quoted && readerFence(quoted.cardId, event.taskId, tasks, cards);
  if (!quoted || !fence) return undefined;
  const line = (words: (saved: string) => string) =>
    quoted.words &&
    englishOf(
      said(CHOICE_LINE, { choice: words(quoted.words.choice), card: words(quoted.words.card) }),
    );
  const mark = (words: string) => (words ? readerSavedLine(fence, words) : words);
  const text = (line((words) => words) === event.text && line(mark)) || mark(event.text);
  // The line's saved message names the words unmarked; an agent reads the marked line alone.
  const { said: _said, ...data } = event.data ?? {};
  const origin = savedOriginOf(event);
  const saved = (words: string) => (words ? readerSavedAnswer(fence, words) : words);
  return {
    fence,
    event: {
      ...event,
      text: withReaderDataReminder(text),
      data: {
        ...data,
        ...(origin?.kind === "chose"
          ? {
              [ORIGIN_NOTE_KEY]: {
                ...origin,
                choice: saved(origin.choice),
                card: saved(wordsOf(origin.card)),
              },
            }
          : {}),
      },
    },
  };
}

type Relayed = { from?: string; text: string; at: number; line?: number };

/** The captain's words a report's event keeps as passed on (`RelayedCaptainWords`). */
function relayedIn(event: TaskEvent): Relayed | undefined {
  const words = event.data?.captainWords as Partial<Relayed> | undefined;
  return words && typeof words.text === "string" && typeof words.at === "number"
    ? (words as Relayed)
    : undefined;
}

/**
 * The captain's words a reader's report passed on, as an agent reads them on
 * the report and in the origin of work filed from it: a click's words are the
 * button's label and the card's title with what the captain wrote after them
 * (`choiceWords`), marked whole when a reader's words reach that card. A
 * reply's words, which name their thread line, and a Crewmate tab line are
 * the captain's alone. The origin names no card, so it is read from the
 * report that passed the same words on.
 */
function servedRelayed(event: TaskEvent, tasks: ChoiceTasks, cards: Cards): TaskEvent {
  const origin = event.kind === "note" ? savedOriginOf(event) : undefined;
  const passed = origin?.kind === "report" ? origin : undefined;
  const words = event.kind === "report" ? relayedIn(event) : passed?.words;
  const reporter = passed?.taskId ?? event.taskId;
  if (!words || words.line !== undefined) return event;
  if (tasks.get(reporter)?.shape?.unsafe_data_reader !== true) return event;
  const from = passed
    ? tasks
        .eventsOfKinds(reporter, ["report"])
        .map(relayedIn)
        .find((said) => said?.at === words.at && said.text === words.text)?.from
    : (words as Relayed).from;
  if (from === CREWMATE_TAB_VIA) return event;
  const fence = readerFence(from, reporter, tasks, cards);
  if (!fence) return event;
  const marked = { ...words, text: readerSavedAnswer(fence, words.text) };
  return {
    ...event,
    data: {
      ...event.data,
      ...(passed ? { [ORIGIN_NOTE_KEY]: { ...passed, words: marked } } : { captainWords: marked }),
    },
  };
}

/**
 * A task's timeline as an agent reads it (the `tasks` read's `timeline`
 * field), every line that quotes the captain's choice on a reader's card
 * served with the card's words marked: the line of work filed from it
 * (`servedChoice`) and the words a report passed on from it
 * (`servedRelayed`). The summary is the line itself, cut to one line and
 * then marked whole when the cut changed it.
 */
export function servedChoiceLines<
  T extends { entry: TimelineEntry; record: TimelineRecord | null },
>(sources: readonly T[], tasks: ChoiceTasks, cards: Cards): T[] {
  return sources.map((source) => {
    const { entry, record } = source;
    if (record?.source !== "task-event") return source;
    const choice = servedChoice(record.event, tasks, cards);
    if (!choice) {
      const event = servedRelayed(record.event, tasks, cards);
      return event === record.event ? source : { ...source, record: { ...record, event } };
    }
    const summary =
      entry.summary === record.event.text
        ? choice.event.text
        : withReaderDataReminder(readerSavedLine(choice.fence, entry.summary));
    return { ...source, entry: { ...entry, summary }, record: { ...record, event: choice.event } };
  });
}
