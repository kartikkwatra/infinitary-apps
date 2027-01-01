import { englishOf, type Said, said } from "@shared/i18n/said";
import type { TimelineEntry } from "@shared/timeline";
import {
  readerSavedLine,
  readerWroteTitle,
  type TitleGraph,
  withReaderDataReminder,
} from "../orchestrator/readerData";
import type { TaskEvent } from "../storage/taskEventStore";
import { savedSaid } from "./taskFeed";
import { isLinkType, linkedLine, unlinkedLine } from "./taskGraph";
import type { TimelineRecord } from "./taskTimeline";

type NamedTask = { id: string; key: string; title: string };

type LinkTasks = {
  get(id: string): NamedTask | undefined;
  resolve(ref: string): NamedTask | undefined;
  graph: TitleGraph;
};

/**
 * The fact of a note that names a task by title and key, such as where a
 * follow-up was filed (`recordNoteTaskFiledWhileWorking`), what a change left
 * open (`recordNoteTaskHoldsFinding`) or which merge filed it.
 */
function naming(event: TaskEvent): { fact: Said; key: string } | undefined {
  const fact = event.kind === "note" ? savedSaid(event.data?.said) : undefined;
  const key = fact?.a?.key;
  return fact && typeof key === "string" && typeof fact.a?.title === "string"
    ? { fact, key }
    : undefined;
}

/**
 * The task a host line names by title: the task a `linked` or `unlinked`
 * line's link runs from (`linkedLine`, `unlinkedLine`), the new parent a
 * `moved` line puts its task under (`TaskService.setParent`), or the one a
 * note's fact gives the key of. A task moved to another project takes a new
 * key, so a note whose key names none now is read by the task it points at.
 */
function titledTask(event: TaskEvent, tasks: LinkTasks): NamedTask | undefined {
  const named = naming(event);
  if (named) {
    const origin = event.ref ?? event.data?.originId;
    return tasks.resolve(named.key) ?? (typeof origin === "string" ? tasks.get(origin) : undefined);
  }
  const id =
    event.kind === "linked" || event.kind === "unlinked"
      ? event.data?.fromId
      : event.kind === "moved"
        ? event.data?.parentId
        : undefined;
  return typeof id === "string" ? tasks.get(id) : undefined;
}

/** The line the host writes for this event, naming its task by the given title. */
function hostLine(event: TaskEvent, from: NamedTask, title: string): string | undefined {
  const key = from.key || from.id;
  const named = naming(event);
  if (named) return englishOf({ ...named.fact, a: { ...named.fact.a, title, key } });
  if (event.kind === "moved") return englishOf(said("recordMovedUnder", { title, key }));
  const type = event.data?.type;
  if (!isLinkType(type)) return undefined;
  return event.kind === "linked" ? linkedLine(type, title, key) : unlinkedLine(type, title);
}

/**
 * A host line naming another task by title, as an agent reads it: a
 * `linked` or `unlinked` line names the task the link runs from, a `moved`
 * line the parent it moved under, and a note the task its fact names. When
 * an unsafe data reader wrote that title, the line is written again with the
 * title between the marks `servedTaskTitle` gives it, and the reminder after
 * the line. A line that no longer reads as written from that task's title
 * and key, since it was retitled or moved to another project's key, is
 * marked whole: its saved title can no longer be told from the host's words.
 */
export function servedLinkEvent(event: TaskEvent, tasks: LinkTasks): TaskEvent {
  const from = titledTask(event, tasks);
  if (!from || !readerWroteTitle(from.id, tasks.graph)) return event;
  const fence = `task:${from.id}`;
  const text =
    hostLine(event, from, from.title) === event.text
      ? (hostLine(event, from, readerSavedLine(fence, from.title)) ?? event.text)
      : readerSavedLine(fence, event.text);
  // The line's saved fact names the title unmarked; an agent reads the marked line alone.
  const { said: _said, ...rest } = event.data ?? {};
  return { ...event, text: withReaderDataReminder(text), data: event.data ? rest : null };
}

/**
 * A task's timeline as an agent reads it (the `tasks` read's `timeline`
 * field), every line naming a task whose title a reader wrote marked
 * (`servedLinkEvent`): its record wherever it shows, and its summary on the
 * task it was written on, which is the line itself, cut to one line and
 * then marked whole when the cut changed it. On the task the link runs from
 * the summary names the other task by key alone (`concernedWords`), while a
 * note read there quotes the whole line, so it is marked whole.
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
      event.taskId !== taskId && event.kind !== "note"
        ? entry.summary
        : entry.summary === event.text
          ? served.text
          : withReaderDataReminder(
              readerSavedLine(`task:${titledTask(event, tasks)?.id}`, entry.summary),
            );
    return { ...source, entry: { ...entry, summary }, record: { ...record, event: served } };
  });
}
