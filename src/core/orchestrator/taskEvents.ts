import { tagExpressionRefusal } from "@shared/tagExpression";
import {
  appEventSource,
  TASK_CLOSED_EVENT as TASK_CLOSED_SPEC,
  TASK_EVENTS_ID,
  TASK_TAGGED_EVENT as TASK_TAGGED_SPEC,
} from "../integrations/appEvents";
import type { IntegrationEventSpec } from "../integrations/binding";
import type { IntegrationsService } from "../integrations/service";
import type { TaskRecord } from "../storage/taskRecords";
import { closedIn } from "../tasks/taskCloses";
import { TaskService } from "../tasks/taskService";
import type { EventLook, EventReading, ListenedEvent, SchedulerEvents } from "./scheduler";
import type { TagWaits } from "./tagWaits";

/**
 * The app's own task events an Automation rule can listen for beside the
 * integrations' (docs/automation.md, "A task closes"), declared with the
 * app's other events (`APP_EVENTS`) so Settings and the agents list them.
 * A task's close is how a dependency between tasks is said everywhere
 * else, so a rule can wait for one: "Not until" waits through it
 * (docs/card-authoring.md).
 */
export { TASK_EVENTS_ID };
export const TASK_CLOSED_EVENT = TASK_CLOSED_SPEC.name;
/** One tag holds every merged part of the named tasks (docs/automation.md, "Work reaches a tag"). */
export const TASK_TAGGED_EVENT = TASK_TAGGED_SPEC.name;

type TaskReader = { resolve(ref: string): TaskRecord | undefined };

/** The task keys a task_tagged rule's tasks filter names, split on commas and spaces. */
export function taggedTaskRefs(filter: Record<string, string> | undefined): string[] {
  return (filter?.tasks ?? "").split(/[\s,]+/).filter(Boolean);
}

/** Why a task_tagged rule's filter could never be looked with; undefined when it can. */
function taggedFilterRefusal(
  tasks: TaskReader,
  filter: Record<string, string> | undefined,
): string | undefined {
  const refs = taggedTaskRefs(filter);
  // i18n-exempt: served to the agent that made the wait
  if (refs.length === 0) return "Name the tasks by their keys.";
  const unknown = refs.find((ref) => !tasks.resolve(ref));
  // i18n-exempt: served to the agent that made the wait
  if (unknown) return `No task is named "${unknown}". Name each task by its key.`;
  return tagExpressionRefusal(filter?.tag);
}

function taskEvent(tasks: TaskReader, spec: IntegrationEventSpec): ListenedEvent {
  return {
    integration: TASK_EVENTS_ID,
    connection: TASK_EVENTS_ID,
    name: appEventSource(TASK_EVENTS_ID)?.name ?? "Tasks",
    event: spec.name,
    label: spec.label,
    kind: TASK_EVENTS_ID,
    every: spec.every,
    filters: [...(spec.filters ?? [])],
    atOnce: true,
    // One tag holding the work is the whole event: its rule completes once it ran.
    ...(spec === TASK_TAGGED_SPEC ? { once: true as const } : {}),
    // A task key that names no task could only fire at once: refuse it.
    checkFilter: (filter) => {
      if (spec.name === TASK_TAGGED_SPEC.name) return taggedFilterRefusal(tasks, filter);
      const ref = filter?.task?.trim() ?? "";
      return tasks.resolve(ref)
        ? undefined
        : `No task is named "${ref}". Name the task by its key.`;
    },
  };
}

const TASK_EVENT_SPECS = [TASK_CLOSED_SPEC, TASK_TAGGED_SPEC];

/**
 * The task events as an event rule reaches them. A close look answers the
 * named task's close once it is closed, whatever closed it; a task the
 * record no longer holds counts as closed. Each cursor only marks that the rule
 * looked, so what happened before the rule's first look still fires it on
 * the next one, and the item's id is carried once, so it never fires twice.
 * A tag look, offered only with the host's tag waits, answers once one tag
 * holds every merged part of the named tasks (`TagWaits.holding`), read
 * again from git on every look; its rule completes after that one run.
 */
export function taskEvents(tasks: TaskReader, tagged?: Pick<TagWaits, "holding">): SchedulerEvents {
  return {
    find: (integration, event) => {
      const spec = TASK_EVENT_SPECS.find((known) => known.name === event);
      if (spec === TASK_TAGGED_SPEC && !tagged) return undefined;
      return isTaskEvents(integration) && spec ? taskEvent(tasks, spec) : undefined;
    },
    look: async (_integration, event, _cursor, filter): Promise<EventLook> => {
      if (event === TASK_TAGGED_EVENT) {
        const named = taggedTaskRefs(filter).map((ref) => tasks.resolve(ref));
        const known = named.filter((task): task is TaskRecord => task !== undefined);
        const holding =
          tagged && known.length === named.length
            ? await tagged.holding(known, filter?.tag)
            : undefined;
        const keys = known.map((task) => task.key || task.id).join(", ");
        return {
          cursor: "looked",
          items: holding
            ? [
                {
                  // The tasks alone, never the tag: another tag later found first is the same event.
                  id: `tagged:${known.map((task) => task.id).join(",")}`,
                  // i18n-exempt: the event's item, served to the first mate in the rule's prompt
                  summary: `${keys} reached tag ${holding.tag} in ${holding.project}`,
                },
              ]
            : [],
        };
      }
      const ref = filter?.task ?? "";
      const task = tasks.resolve(ref);
      if (task && !TaskService.isClosed(task)) return { cursor: "looked", items: [] };
      return {
        cursor: "looked",
        items: [
          {
            id: `closed:${task?.id ?? ref}`,
            summary: task ? `${task.key} ${task.title} closed` : `${ref} is gone`,
          },
        ],
      };
    },
  };
}

function isTaskEvents(integration: string): boolean {
  return appEventSource(integration)?.id === TASK_EVENTS_ID;
}

/**
 * The integrations as an event rule reaches them (docs/automation.md,
 * "Events"), with one reading of what is connected for a caller asking
 * about many rules at once.
 */
export function integrationEvents(
  integrations: Pick<IntegrationsService, "listenable" | "reading" | "look" | "show">,
): SchedulerEvents {
  // A hold's rule hands what arrived to its task, whose conversation then holds the words.
  const lookThrough =
    (look: IntegrationsService["look"]): SchedulerEvents["look"] =>
    (integration, event, cursor, filter, connection, task, project) =>
      look(
        integration,
        event,
        cursor,
        filter,
        connection,
        task ? { kind: "task", taskId: task } : undefined,
        project,
      );
  return {
    find: (integration, event) => integrations.listenable(integration, event),
    refused: (integration) => {
      const shown = integrations.show(integration);
      return "refused" in shown && typeof shown.text === "string" ? shown.text : undefined;
    },
    snapshot: () => {
      const reading = integrations.reading();
      return {
        find: (integration, event) => reading.listenable(integration, event),
        look: lookThrough(reading.look),
      };
    },
    look: lookThrough((...args) => integrations.look(...args)),
  };
}

export function withTaskEvents(
  tasks: TaskReader,
  others?: SchedulerEvents,
  tagged?: Pick<TagWaits, "holding">,
): SchedulerEvents {
  const own = taskEvents(tasks, tagged);
  const across = (theirs: EventReading | undefined): EventReading => ({
    find: (integration, event) => own.find(integration, event) ?? theirs?.find(integration, event),
    look: (integration, event, cursor, filter, connection, task, project) =>
      isTaskEvents(integration)
        ? own.look(integration, event, cursor, filter, connection)
        : theirs
          ? theirs.look(integration, event, cursor, filter, connection, task, project)
          : Promise.reject(new Error(`Nothing connected tells "${event}" from "${integration}".`)),
  });
  return {
    ...across(others),
    // A task source's name is always its own, so only another source's name is refused.
    refused: (integration) =>
      isTaskEvents(integration) ? undefined : others?.refused?.(integration),
    snapshot: () => across(others?.snapshot?.() ?? others),
  };
}

/**
 * Every close looks at once at the rules waiting for one, rather than at
 * the next minute. Returns the unsubscribe.
 */
export function lookOnClose(
  tasks: Pick<TaskService, "onChange">,
  scheduler: { lookNow(integration: string): void },
): () => void {
  return tasks.onChange((change) => {
    if (closedIn(change).length > 0) scheduler.lookNow(TASK_EVENTS_ID);
  });
}
