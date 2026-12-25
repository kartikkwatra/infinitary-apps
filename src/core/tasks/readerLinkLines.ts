import type { TimelineEntry } from "@shared/timeline";
import {
  readerSavedLine,
  readerWroteTitle,
  type TitleGraph,
  withReaderDataReminder,
} from "../orchestrator/readerData";
import type { TaskEvent } from "../storage/taskEventStore";
import type { TaskLinkType } from "../storage/taskLinkStore";
import { isLinkType, linkedLine, unlinkedLine } from "./taskGraph";
import type { TimelineRecord } from "./taskTimeline";

type LinkTasks = {
  get(id: string): { id: string; key: string; title: string } | undefined;
  graph: TitleGraph;
};

/**
 * A `linked` or `unlinked` event as an agent reads it. Its line names the
 * task the link runs from by title (`linkedLine`, `unlinkedLine`); when an
 * unsafe data reader wrote that title, the line is written again with the
 * title between the marks `servedTaskTitle` gives it, and the reminder after
 * the line. A line that no longer reads as written from that task's title
 * and key, since it was retitled or moved to another project's key, is
 * marked whole: its saved title can no longer be told from the host's words.
 */
export function servedLinkEvent(event: TaskEvent, tasks: LinkTasks): TaskEvent {
  const fromId = event.data?.fromId;
  if ((event.kind !== "linked" && event.kind !== "unlinked") || typeof fromId !== "string")
    return event;
  const from = tasks.get(fromId);
  if (!from || !readerWroteTitle(from.id, tasks.graph)) return event;
  const type = event.data?.type;
  const fence = `task:${from.id}`;
  const line = (linkType: TaskLinkType, title: string) =>
    event.kind === "linked"
      ? linkedLine(linkType, title, from.key || from.id)
      : unlinkedLine(linkType, title);
  const text =
    isLinkType(type) && line(type, from.title) === event.text
      ? line(type, readerSavedLine(fence, from.title))
      : readerSavedLine(fence, event.text);
  // The line's saved fact names the title unmarked; an agent reads the marked line alone.
  const { said: _said, ...rest } = event.data ?? {};
  return { ...event, text: withReaderDataReminder(text), data: event.data ? rest : null };
}

/**
 * A task's timeline as an agent reads it (the `tasks` read's `timeline`
 * field), every link line naming a task whose title a reader wrote marked
 * (`servedLinkEvent`): its record wherever it shows, and its summary on the
 * task it was written on, which is the line itself, cut to one line and
 * then marked whole when the cut changed it. On the task the link runs from
 * the summary names the other task by key alone (`concernedWords`).
 */
export function servedLinkLines<T extends { entry: TimelineEntry; record: TimelineRecord | null }>(
  taskId: string,
  sources: readonly T[],
  tasks: LinkTasks,
): T[] {
  return sources.map((source) => {
    const { entry, record } = source;
    if (record?.source !== "task-event") return source;
    const event = record.event;
    const served = servedLinkEvent(event, tasks);
    if (served === event) return source;
    const summary =
      event.taskId !== taskId
        ? entry.summary
        : entry.summary === event.text
          ? served.text
          : withReaderDataReminder(readerSavedLine(`task:${event.data?.fromId}`, entry.summary));
    return { ...source, entry: { ...entry, summary }, record: { ...record, event: served } };
  });
}
