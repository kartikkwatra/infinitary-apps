import { inLanguage } from "./i18n/current.ts";
import { SOURCE_LANGUAGE } from "./i18n/languages.ts";
import * as m from "./i18n/messages.generated.ts";
import { englishOf, type Said, said } from "./i18n/said.ts";
import { type NamedLine, namedLine, namedLinesText, namesLeftOut } from "./namedList.ts";
import type { RecordBarEnd } from "./recordBarRule";
import type { DropTaskReview } from "./taskLifecycleOps";
import type { DropEffects } from "./tasks";

/**
 * The captain's Drop task (FI3-243, from the accepted plan FI3-242; in every
 * open state since FI3-565 piece 4). Both are the one drop (INF-3169's piece
 * 4, `TaskDrop`): on never-started work the record is dropped/cancelled and
 * its open parts stay planned, never cascaded; on started work its crewmate
 * stops and a copy of its unfinished work is kept. The
 * top-right minus only hides the record, so its name is not the action that
 * ends the task.
 */

export const DROP_WORDS = {
  get task() {
    return m.recordDropTask();
  },
  get stale() {
    return m.recordDropReviewStale();
  },
};
/**
 * Worded by its message's own function, never `englishOf`: the design library
 * exports it, so a lookup by name here would keep the whole catalog in every panel.
 */
export const DROP_TASK_LABEL = inLanguage(SOURCE_LANGUAGE, () => m.recordDropTask());
export const DROP_CANCEL_LABEL = m.recordDropCancel();
export const HIDE_RECORD_LABEL = "Hide";

/** Preset reason. Not a field the captain fills in. */
export const NO_LONGER_WANTED = "No longer wanted";

/** The record's Activity line for such a close, a fact each reader words in its own language. */
export const DROPPED_BEFORE_START_SAID: Said = said("recordClosedBeforeStart");
export const DROPPED_BEFORE_START_ACTIVITY = englishOf(DROPPED_BEFORE_START_SAID);

/** Typed fact on the close event. Activity reads this, never the sentence. */
export const DROP_BEFORE_START = "beforeStart";

export const DROP_REVIEW_STALE = englishOf(said("recordDropReviewStale"));

/** Drop task's one question, saying whether unfinished work is kept (the captain's `end_verb`). */
export function dropConfirmLead(key: string, started = false): string {
  return started ? m.recordDropStarted({ key }) : m.recordDropUnstarted({ key });
}

/**
 * The cards a drop takes down before the captain answered them: one sentence
 * each while a sentence could name them all, and one for all of them past that.
 */
function openCardsLine(
  questions: readonly { title: string }[] | null | undefined,
): NamedLine | null {
  if (!questions?.length) return null;
  const titles = questions.map(({ title }) => title);
  if (namesLeftOut(titles) === 0)
    return { text: titles.map((title) => m.recordDropOpenCard({ title })).join(" ") };
  return namedLine(titles, (few) => m.recordDropOpenCards({ count: titles.length, titles: few }));
}

type DropTask = { key: string; title?: string };

/** A sentence naming tasks by key, whose rows say each one's title too. */
function taskLine(tasks: readonly DropTask[], say: (keys: string) => string): NamedLine | null {
  if (tasks.length === 0) return null;
  return namedLine(
    tasks.map(({ key }) => key),
    say,
    tasks.map(({ key, title }) => (title ? `${key} ${title}` : key)),
  );
}

function waitingLine(waiting: readonly DropTask[]): NamedLine | null {
  return taskLine(waiting, (keys) => m.recordDropWaiting({ count: waiting.length, keys }));
}

function underwayLine(underway: readonly DropTask[]): NamedLine | null {
  return taskLine(underway, (keys) => m.recordDropUnderway({ count: underway.length, keys }));
}

/**
 * What a drop does to the task's open parts (INF-3169's one drop): they stay
 * planned, and one that started keeps working.
 */
function partsLines(
  parts: readonly { key: string; title: string; started?: boolean }[],
): NamedLine[] {
  const planned = parts.filter((part) => !part.started);
  const started = parts.filter((part) => part.started);
  return [
    taskLine(planned, (keys) => m.recordDropPartsPlanned({ count: planned.length, keys })),
    taskLine(started, (keys) => m.recordDropPartsStarted({ count: started.length, keys })),
  ].filter((line) => line !== null);
}

/*
 * Each sentence alone, as text, for a panel that draws its own question
 * (docs/personal-panels.md): a panel saved before the rows calls these.
 */

export function dropOpenCardsLine(
  questions: readonly { title: string }[] | null | undefined,
): string | null {
  return openCardsLine(questions)?.text ?? null;
}

export function dropWaitingLine(waiting: readonly { key: string }[]): string | null {
  return waitingLine(waiting)?.text ?? null;
}

export function dropUnderwayLine(underway: readonly { key: string }[]): string | null {
  return underwayLine(underway)?.text ?? null;
}

export function dropPartsLine(
  parts: readonly { key: string; title: string; started?: boolean }[],
): string | null {
  return namedLinesText(partsLines(parts)) || null;
}

/**
 * Drop task's first press on the record: never-started work whose record
 * lists no effects is refused, since the question could not name what the
 * drop leaves behind. Worded at the call, so the window says it in its own
 * language and the phone's generated record in the source language.
 */
export function dropRefusalOf(
  end: RecordBarEnd,
  effects: DropEffects | null | undefined,
): string | null {
  return end === "drop-task" && !effects ? m.recordDropReviewStale() : null;
}

/**
 * Drop task's question on the record: its lead, then the cards it takes
 * down unanswered (`TaskDetail.openQuestions`), then, for never-started
 * work, what happens to its parts and to the tasks waiting on it or already
 * working. Each is a sentence whose view opens the names it leaves out.
 */
export function dropQuestionOf(
  key: string,
  end: RecordBarEnd,
  effects: DropEffects | null | undefined,
  questions?: readonly { title: string }[],
): NamedLine[] {
  const consequences =
    end === "drop-task" && effects
      ? [...partsLines(effects.parts), waitingLine(effects.waiting), underwayLine(effects.underway)]
      : [];
  return [
    { text: dropConfirmLead(key, end === "stop-task") },
    openCardsLine(questions),
    ...consequences,
  ].filter((line) => line !== null);
}

export function dropStartedRefusal(taskKey: string): string {
  return `Cannot drop ${taskKey}: it just started.`;
}

export function dropIneligibleRefusal(taskKey: string): string {
  return `Cannot drop ${taskKey}: it is not unstarted work.`;
}

export function dropMissingRefusal(taskKey: string): string {
  return `Cannot drop ${taskKey}: that task is not here.`;
}

/** Keys the captain confirmed, in a stable order. */
export function dropReviewKeys(effects: {
  parts: readonly { key: string }[];
  waiting: readonly { key: string }[];
  underway: readonly { key: string }[];
}): DropTaskReview {
  const keys = (rows: readonly { key: string }[]) => rows.map((row) => row.key).sort();
  return {
    parts: keys(effects.parts),
    waiting: keys(effects.waiting),
    underway: keys(effects.underway),
  };
}

export function sameDropReview(left: DropTaskReview, right: DropTaskReview): boolean {
  const same = (a: readonly string[], b: readonly string[]) => {
    if (a.length !== b.length) return false;
    const rightKeys = [...b].sort();
    return [...a].sort().every((key, index) => key === rightKeys[index]);
  };
  return (
    same(left.parts, right.parts) &&
    same(left.waiting, right.waiting) &&
    same(left.underway, right.underway)
  );
}
