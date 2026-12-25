import type { TimelineEntry } from "@shared/timeline";
import { timelineSummaryLine } from "@shared/timelineWords";
import { withReaderDataReminder } from "../orchestrator/readerData";
import { servedTypedReply } from "../orchestrator/readerReplies";
import type { AskRecord } from "../storage/askStore";
import type { TaskEvent } from "../storage/taskEventStore";
import type { TaskTimeline, TimelineRecord } from "./taskTimeline";

type AskTasks = {
  get(id: string): { shape?: { unsafe_data_reader?: boolean } | null } | undefined;
  capture: { getAsk(id: string): Pick<AskRecord, "typedUnder"> | undefined };
};

type ReplyUnder = Pick<TaskTimeline, "replyUnder">;

/**
 * A captain's message as an agent reads it on any task it reached (the
 * `ask` event): one typed under a card whose words a reader wrote carries
 * those words, marked as every read of the reply marks them
 * (`servedTypedReply`).
 */
function servedAsk(
  event: TaskEvent,
  tasks: AskTasks,
  cards: ReplyUnder,
): { event: TaskEvent; mark: (words: string) => string } | undefined {
  if (event.kind !== "ask") return undefined;
  const askId = typeof event.data?.askId === "string" ? event.data.askId : event.ref;
  const typed = askId ? tasks.capture.getAsk(askId)?.typedUnder : undefined;
  if (!typed) return undefined;
  const served = servedTypedReply(tasks, typed, event.text, cards.replyUnder(typed));
  return served && { event: { ...event, text: served.text }, mark: served.mark };
}

/**
 * A task's timeline as an agent reads it (the `tasks` read's `timeline`
 * field), every captain's message typed under a reader's card served with
 * the card's words marked (`servedAsk`). Its summary stays when it is
 * the served line's first line, which then holds none of the card's words,
 * and is marked whole otherwise, as when it names a note's excerpt.
 */
export function servedAskLines<T extends { entry: TimelineEntry; record: TimelineRecord | null }>(
  sources: readonly T[],
  tasks: AskTasks,
  cards: ReplyUnder,
): T[] {
  return sources.map((source) => {
    const { entry, record } = source;
    if (record?.source !== "task-event") return source;
    const served = servedAsk(record.event, tasks, cards);
    if (!served) return source;
    const summary =
      entry.summary === timelineSummaryLine(served.event.text)
        ? entry.summary
        : withReaderDataReminder(served.mark(entry.summary));
    return { ...source, entry: { ...entry, summary }, record: { ...record, event: served.event } };
  });
}
