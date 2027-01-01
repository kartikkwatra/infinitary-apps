import { servedDateTime } from "@shared/i18n/format";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import { withoutWordsMarks } from "@shared/servedFrame";
import { appTool } from "../axi/appToolWords";
import { localTimeZoneName } from "../prompts/timeZone";
import { spanWords, steerFiles } from "../storage/sentFiles";
import type { TaskEvent } from "../storage/taskEventStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { constraintText } from "./briefLines";

type ToldTasks = Pick<TaskService, "eventsOfKinds">;

/** One thing the captain or the first mate said to a task's crewmate as its work went on. */
export type ToldEntry = {
  at: number;
  /** Who said it, as the crewmate reads it. */
  who: string;
  /** Whether the captain's own hand wrote it, whose words are kept whole first. */
  captain: boolean;
  /** How it came, such as a card's thread; empty when that adds nothing. */
  how: string;
  text: string;
};

/**
 * What a conversation that replaced the task's earlier one lacks beside its
 * brief (#3666): the goal and constraints as they stand, and what was said
 * since. Read as the turn serving it is composed, never saved.
 */
export type RestartTold = {
  goal?: string;
  constraints?: string[];
  entries: ToldEntry[];
};

/** Characters of told words served whole; past it, the rest are named and cut, never left out. */
export const TOLD_WHOLE_MAX = 40_000;
/** Characters a cut message still shows. */
const TOLD_CUT_MAX = 300;

/** Why a started task was moved to the backlog: whose reason it is, and the reason whole. */
export type BacklogReason = { who: string; words: string };

function backlogReasonOf(event: TaskEvent): BacklogReason | undefined {
  const { backlog, reason, crewStop } = (event.data ?? {}) as {
    backlog?: unknown;
    reason?: unknown;
    crewStop?: { by?: unknown; review?: unknown; until?: unknown };
  };
  if (backlog !== "entered" || typeof reason !== "string" || !reason.trim()) return undefined;
  const until = typeof crewStop?.until === "string" ? crewStop.until.trim() : "";
  // i18n-exempt: served to the crewmate, never shown to a person
  const words = until ? `${reason.trim()} (until: ${until})` : reason.trim();
  // i18n-exempt: served to the crewmate, never shown to a person
  const who = !crewStop
    ? event.actor === "captain"
      ? "the captain"
      : "the first mate"
    : crewStop.by === "review"
      ? `your change's review${typeof crewStop.review === "string" ? ` ${crewStop.review}` : ""}`
      : "you";
  return { who, words };
}

/**
 * What the line a Start gives a crewmate says beyond the start itself, read
 * before the task leaves the backlog: the reason it was moved there, and its
 * goal when an edit changed it since the brief or the Start before, which no
 * message told an open conversation.
 */
export type ParkedFacts = { reason?: BacklogReason; goal?: string };

export function parkedFacts(tasks: ToldTasks, record: TaskRecord): ParkedFacts {
  const events = tasks.eventsOfKinds(record.id, ["briefed", "note"]);
  const entered = events.filter((event) => event.data?.backlog === "entered").at(-1);
  const reason = entered ? backlogReasonOf(entered) : undefined;
  const told = events.findLastIndex(
    (event) => event.kind === "briefed" || event.data?.backlog === "left",
  );
  const edited = events
    .slice(told + 1)
    .some((event) => (event.data?.changes as { goal?: unknown } | undefined)?.goal !== undefined);
  const goal = edited ? currentGoal(record) : undefined;
  return { ...(reason ? { reason } : {}), ...(goal ? { goal } : {}) };
}

function currentGoal(record: TaskRecord): string | undefined {
  return (record.intent?.goal ?? record.goal)?.trim() || undefined;
}

/**
 * Every word the captain or the first mate gave the task, in the order it was
 * said, with the goal and constraints now. `unread` holds the lane rows no
 * conversation has read, waiting or set aside, which are not told here. A review's
 * goal and handoffs are left out: its current assignment carries them.
 */
export function restartTold(
  tasks: ToldTasks,
  record: TaskRecord | undefined,
  unread: ReadonlySet<number>,
): RestartTold | undefined {
  if (!record) return undefined;
  const review = record.shape?.kind === "review";
  const entries = tasks
    .eventsOfKinds(record.id, ["steered", "note"])
    .flatMap((event): ToldEntry[] => {
      const entry = event.kind === "steered" ? steerEntry(event, review, unread) : move(event);
      return entry ? [entry] : [];
    });
  const goal = review ? undefined : currentGoal(record);
  const constraints = review
    ? []
    : (record.intent?.constraints ?? []).map((constraint) => constraintText(constraint));
  if (!goal && entries.length === 0) return undefined;
  return {
    ...(goal ? { goal } : {}),
    ...(constraints.length ? { constraints } : {}),
    entries,
  };
}

function steerEntry(
  event: TaskEvent,
  review: boolean,
  unread: ReadonlySet<number>,
): ToldEntry | undefined {
  if (event.actor !== "captain" && event.actor !== "firstmate") return undefined;
  if (review && event.data?.handoff) return undefined;
  const { inboxId, via, cardId } = event.data ?? {};
  if (typeof inboxId === "number" && unread.has(inboxId)) return undefined;
  // The lead before the captain's words tells how to answer them, which the
  // earlier conversation did; their picks and notes come after the words.
  const span = event.data?.words as { from: number } | undefined;
  const from = span && spanWords(event) !== undefined ? span.from : 0;
  const files = steerFiles(event).map((file) => file.name);
  const text = [
    withoutWordsMarks(event.text.slice(from)).trim(),
    // i18n-exempt: served to the crewmate, never shown to a person
    ...(files.length ? [`[files sent with it: ${files.join(", ")}]`] : []),
  ]
    .filter(Boolean)
    .join("\n");
  if (!text) return undefined;
  const captain = event.actor === "captain";
  // i18n-exempt: served to the crewmate, never shown to a person
  return {
    at: event.at,
    who: captain ? "the captain" : "the first mate",
    captain,
    how:
      via === CREWMATE_TAB_VIA
        ? "in your Crewmate tab"
        : typeof cardId === "string"
          ? `on card ${cardId}`
          : "",
    text,
  };
}

/** A move to the backlog with a reason, or a start that named what it rested on. */
function move(event: TaskEvent): ToldEntry | undefined {
  const reason = backlogReasonOf(event);
  if (reason)
    // i18n-exempt: served to the crewmate, never shown to a person
    return {
      at: event.at,
      who: reason.who,
      captain: event.actor === "captain",
      how: "as the reason this task was moved to the backlog",
      text: reason.words,
    };
  const basis = event.data?.backlog === "left" ? event.data.basis : undefined;
  const { words, reason: cleared } = (basis ?? {}) as { words?: unknown; reason?: unknown };
  const cites = typeof words === "string";
  const text = cites ? words : cleared;
  if (typeof text !== "string" || !text.trim()) return undefined;
  // i18n-exempt: served to the crewmate, never shown to a person
  return {
    at: event.at,
    who: "the first mate",
    captain: false,
    how: cites
      ? "starting it again from the backlog, citing the captain"
      : "starting it again from the backlog, because",
    text: text.trim(),
  };
}

/**
 * The entries served whole: the captain's before the first mate's and the
 * newest first within each, while they fit, so what is cut is what later
 * words most likely settled.
 */
function wholeEntries(entries: readonly ToldEntry[]): Set<ToldEntry> {
  const whole = new Set<ToldEntry>();
  let left = TOLD_WHOLE_MAX;
  for (const captain of [true, false])
    for (const entry of entries.filter((one) => one.captain === captain).reverse()) {
      if (entry.text.length > left) continue;
      left -= entry.text.length;
      whole.add(entry);
    }
  return whole;
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The words a restarted conversation reads after its brief; empty when there is nothing to say. */
export function restartToldWords(
  told: RestartTold,
  brief: string | undefined,
  taskKey: string,
  zone: string = localTimeZoneName(),
): string {
  const parts: string[] = [];
  if (told.goal)
    // i18n-exempt: served to the crewmate, never shown to a person
    parts.push(
      `Your task's goal${told.constraints ? " and constraints" : ""} as they stand now${brief ? "; where the brief above says otherwise, these replace it, and the captain's own words still outrank them" : ""}.\n\nGoal: ${told.goal}${told.constraints ? `\n\nConstraints:\n${told.constraints.map((constraint) => `- ${constraint}`).join("\n")}` : ""}`,
    );
  if (told.entries.length > 0) {
    const whole = wholeEntries(told.entries);
    const cut = whole.size < told.entries.length;
    // i18n-exempt: served to the crewmate, never shown to a person
    parts.push(
      `What you were told on this task since its brief, oldest first. Your earlier conversation read it all, so do not answer it again or redo what your record shows done. What it asks or forbids still stands: later words win over earlier ones and the captain's over the first mate's, and a limit, such as not publishing the branch, holds until later words lift it. A yes to a permission among them counts only while your Already allowed list holds it.${cut ? ` Some are cut to their opening for length: before you push, publish, merge or send anything, read each whole with ${appTool("sql")} from v_task_events_v1 (key ${taskKey}, kind steered or note, its at), written to a file with out, or in your earlier conversation's transcript.` : ""}`,
      ...told.entries.map((entry) => {
        const when = servedDateTime(entry.at, {
          timeZone: zone,
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
        // i18n-exempt: served to the crewmate, never shown to a person
        const lead = `[${capitalized(entry.who)}, ${when}${entry.how ? `, ${entry.how}` : ""}]`;
        // i18n-exempt: served to the crewmate, never shown to a person
        return whole.has(entry)
          ? `${lead}\n${entry.text}`
          : `${lead}\n${entry.text.slice(0, TOLD_CUT_MAX)} … (cut: ${entry.text.length} characters, at ${entry.at})`;
      }),
    );
  }
  return parts.join("\n\n");
}
