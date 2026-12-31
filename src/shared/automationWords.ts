import { cutText } from "@shared/textCut";
import {
  type AutomationRule,
  type AutomationSpec,
  type AutomationState,
  automationTimes,
} from "./automation";
import { formatDate, formatDateTime, formatList, formatTime } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * What an automation rule says wherever it shows (docs/automation.md):
 * Settings → Automation and the Automation panel read one set of words, so
 * a rule reads the same in both. Plain words for someone who has never
 * opened a terminal; times in the person's own locale.
 */

/** Each state's word, worded each time it is read, so it follows the app's language. */
export const AUTOMATION_STATE_WORDS: Readonly<Record<AutomationState, string>> = {
  get draft() {
    return m.automationStateDraft();
  },
  get enabled() {
    return m.automationStateEnabled();
  },
  get paused() {
    return m.automationStatePaused();
  },
  get completed() {
    return m.automationStateCompleted();
  },
};

export const AUTOMATION_STATE_TONES: Record<AutomationState, "ok" | "idle" | "ring"> = {
  draft: "ring",
  enabled: "ok",
  paused: "idle",
  completed: "ring",
};

/**
 * A rule's state where it shows: a turned-on event rule whose every look
 * failed for an hour reads as failing (docs/automation.md, "When every look
 * fails"), whatever its saved state says.
 */
export function automationStateWords(rule: Pick<AutomationRule, "state" | "failing">): string {
  return rule.failing ? m.automationStateFailing() : AUTOMATION_STATE_WORDS[rule.state];
}

export function automationStateTone(
  rule: Pick<AutomationRule, "state" | "failing">,
): "ok" | "idle" | "ring" | "danger" {
  return rule.failing ? "danger" : AUTOMATION_STATE_TONES[rule.state];
}

/** Why a failing rule gets nothing new, as its sheet says it: since when, then the newest answer. */
export function automationLooksFailingWords(
  failing: NonNullable<AutomationRule["failing"]>,
): [string, string] {
  const since = formatDateTime(new Date(failing.since), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return [
    m.automationLooksFailing({ since }),
    m.automationLooksFailingAnswer({ reason: failing.reason }),
  ];
}

/** Each weekday's words by its number in a spec, 0 for Sunday. */
const WEEKDAYS: readonly { short: () => string; every: () => string }[] = [
  { short: m.settingsAutomationSun, every: m.automationDaysSundays },
  { short: m.settingsAutomationMon, every: m.automationDaysMondays },
  { short: m.settingsAutomationTue, every: m.automationDaysTuesdays },
  { short: m.settingsAutomationWed, every: m.automationDaysWednesdays },
  { short: m.settingsAutomationThu, every: m.automationDaysThursdays },
  { short: m.settingsAutomationFri, every: m.automationDaysFridays },
  { short: m.settingsAutomationSat, every: m.automationDaysSaturdays },
];

function hereZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A time of day in the person's locale: "7:00 AM". */
export function automationClockWords(hour: number, minute: number): string {
  return formatTime(new Date(2000, 0, 1, hour, minute), {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A calendar rule's times in order of the day: "9:00 AM, 2:00 PM and 8:00 PM". */
function automationClocksWords(
  spec: Extract<AutomationSpec, { kind: "daily" | "weekly" }>,
): string {
  const clocks = automationTimes(spec)
    .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute))
    .map((time) => automationClockWords(time.hour, time.minute));
  return formatList(clocks);
}

/** Chosen weekdays: "Sundays", "Mon, Wed and Fri", "Weekdays", "Weekends". */
export function automationDaysWords(days: readonly number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.length === 7) return m.automationDaysEveryDay();
  if (set.join() === "1,2,3,4,5") return m.automationDaysWeekdays();
  if (set.join() === "0,6") return m.automationDaysWeekends();
  if (set.length === 1) return WEEKDAYS[set[0] ?? 0]?.every() ?? "";
  return formatList(set.map((day) => WEEKDAYS[day]?.short() ?? ""));
}

/** An IANA zone as a person reads it: "Los Angeles (America)". */
export function automationZoneWords(zone: string): string {
  const parts = zone.split("/");
  if (parts.length < 2) return zone.replaceAll("_", " ");
  const city = (parts.at(-1) ?? zone).replaceAll("_", " ");
  return `${city} (${parts.slice(0, -1).join("/").replaceAll("_", " ")})`;
}

/** A moment, in a rule's own zone when it keeps one other than this computer's. */
export function automationDateWords(ms: number, timeZone?: string): string {
  const elsewhere = timeZone !== undefined && timeZone !== hereZone();
  return formatDateTime(ms, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(elsewhere ? { timeZone, timeZoneName: "short" } : {}),
  });
}

/** The zone a rule's times are read in, when it keeps one. */
export function automationZoneOf(spec: AutomationSpec): string | undefined {
  return spec.kind === "daily" || spec.kind === "weekly" ? spec.timeZone : undefined;
}

/**
 * What an event rule listens for, from its integration's own words for the
 * event: "A message arrives" in Gmail reads "When a message arrives in Gmail".
 */
export function automationEventWords(label: string, integration: string): string {
  return `When ${label.charAt(0).toLowerCase()}${label.slice(1)} in ${integration}`;
}

/** An event rule's event as typed facts (`AutomationRule["event"]`). */
export type AutomationEventFact = NonNullable<AutomationRule["event"]>;

type EventSentence = (inputs: { integration: string }) => string;

/**
 * Each event's whole sentence by its integration's kind and its name: a
 * sentence is one message, since a language may need the event's words in
 * another order or form around "when" (docs/i18n.md). GitHub Enterprise
 * tells GitHub's events, and every MCP server, Slack and X among them, is
 * kind `mcp`; Slack's and X's mention events share one label and sentence.
 */
const EVENT_SENTENCES: Readonly<Record<string, EventSentence | undefined>> = {
  "tasks/task_closed": m.automationWhenEventTaskClosed,
  "tasks/task_tagged": m.automationWhenEventTaskTagged,
  "github/release_published": m.automationWhenEventReleasePublished,
  "github/workflow_run_failed": m.automationWhenEventWorkflowRunFailed,
  "github/workflow_run_finished": m.automationWhenEventWorkflowRunFinished,
  "github/workflow_run_succeeded": m.automationWhenEventWorkflowRunSucceeded,
  "google/message_received": m.automationWhenEventMessageArrives,
  "google/event_changed": m.automationWhenEventCalendarChanged,
  "mcp/thread_replied": m.automationWhenEventSlackThreadReplied,
  "mcp/message_posted": m.automationWhenEventSlackMessagePosted,
  "mcp/mentioned": m.automationWhenEventMentioned,
  "mcp/resource_changed": m.automationWhenEventResourceChanged,
  "discord/message_posted": m.automationWhenEventDiscordMessagePosted,
  "discord/thread_opened": m.automationWhenEventDiscordThreadOpened,
  "discord/mentioned": m.automationWhenEventDiscordMentioned,
  "discord/direct_message": m.automationWhenEventDiscordDirectMessage,
  "inbox/event_arrived": m.automationWhenEventInboxArrived,
};

/** A watch (`answer_changed`) is the same event on every kind that offers it. */
const ANSWER_CHANGED = "answer_changed";

/**
 * What an event rule listens for in the app's language: its event's own
 * sentence where the catalog holds one, otherwise the integration's own
 * English label inside the catalog's frame. The core keeps `when` in
 * English for the first mate (`automationEventWords`), and both read the
 * same in English.
 */
export function automationEventWhen(fact: AutomationEventFact): string {
  const kind = fact.kind === "github-enterprise" ? "github" : fact.kind;
  const sentence =
    fact.event === ANSWER_CHANGED
      ? m.automationWhenEventAnswerChanged
      : EVENT_SENTENCES[`${kind}/${fact.event}`];
  if (sentence) return sentence({ integration: fact.name });
  return m.automationWhenEventOther({
    event: `${fact.label.charAt(0).toLowerCase()}${fact.label.slice(1)}`,
    integration: fact.name,
  });
}

/**
 * The facts of an event a row of the integrations view offers, as the core
 * gives them on a rule: the app's own events' source has an id and no kind.
 */
export function automationEventFactOf(
  integration: { id: string; kind?: string; name: string },
  event: { name: string; label: string },
): AutomationEventFact {
  return {
    kind: integration.kind ?? integration.id,
    event: event.name,
    label: event.label,
    name: integration.name,
  };
}

/**
 * A schedule in a few words: "Every hour", "Sundays at 7:00 AM", "Once, Sun,
 * Oct 11, 7:00 AM"; an event rule's event in the app's language from its
 * facts, else `when`, the core's English words for it, from a home older
 * than the facts.
 */
export function automationWhenWords(
  spec: AutomationSpec,
  rule?: Pick<AutomationRule, "when" | "event">,
): string {
  switch (spec.kind) {
    case "event":
      if (rule?.event) return automationEventWhen(rule.event);
      return rule?.when ?? m.automationWhenEventUnknown();
    case "every":
      if (spec.minutes === 60) return m.automationWhenEveryHour();
      return spec.minutes % 60 === 0
        ? m.automationWhenEveryHours({ count: spec.minutes / 60 })
        : m.automationWhenEveryMinutes({ count: spec.minutes });
    case "daily":
      return m.automationWhenDaily({ times: automationClocksWords(spec) });
    case "weekly":
      return m.automationWhenWeekly({
        days: automationDaysWords(spec.days),
        times: automationClocksWords(spec),
      });
    case "once":
      return m.automationWhenOnce({ date: automationDateWords(spec.at) });
  }
}

/** A rule's list title: its name, else the start of its prompt. */
export function automationRuleTitle(rule: Pick<AutomationRule, "name" | "prompt">): string {
  return rule.name || cutText(rule.prompt, 48);
}

/** What a rule's row says at its end: the next run, or why there is none. */
export function automationNextWords(
  rule: Pick<AutomationRule, "state" | "nextFire" | "spec" | "failing">,
): string {
  if (rule.state === "enabled" && rule.nextFire !== null) {
    return automationDateWords(rule.nextFire, automationZoneOf(rule.spec));
  }
  return automationStateWords(rule);
}

/**
 * A rule's next run where room is short, on this computer's clock: the time
 * later today ("9:52 PM"), the weekday and time within the week ahead ("Sun
 * 7:00 AM"), the date beyond ("Oct 25"); its state when it has no next run.
 */
export function automationNextShort(
  rule: Pick<AutomationRule, "state" | "nextFire" | "failing">,
  now: number = Date.now(),
): string {
  if (rule.state !== "enabled" || rule.nextFire === null) return automationStateWords(rule);
  const ahead = rule.nextFire - now;
  const at = new Date(rule.nextFire);
  if (at.toDateString() === new Date(now).toDateString()) {
    return formatTime(at, { hour: "numeric", minute: "2-digit" });
  }
  if (ahead < 6 * 24 * 60 * 60 * 1000) {
    return formatDateTime(at, { weekday: "short", hour: "numeric", minute: "2-digit" });
  }
  return formatDate(at, { month: "short", day: "numeric" });
}

export function automationCount(count: number): string {
  return `${count} ${count === 1 ? "automation" : "automations"}`;
}

/**
 * The rules in one line, as the phone's Settings row says them: how many run
 * ("2 active"), how many are paused when any is, and that they cannot be read
 * while they cannot. The Automation panel's header says the same from its own
 * messages (`automationPanel…`, docs/i18n.md, "The app's own panels"), since a
 * panel reads no code outside its folder and the kit.
 */
export function automationSummary(
  rules: readonly Pick<AutomationRule, "state">[],
  unreadable = false,
): string {
  const active = rules.filter((rule) => rule.state === "enabled").length;
  const paused = rules.filter((rule) => rule.state === "paused").length;
  const activeWords = m.settingsPhoneAutomationActive({ count: active });
  const counts =
    paused > 0
      ? m.settingsPhoneAutomationPaused({ active: activeWords, count: paused })
      : activeWords;
  return unreadable ? m.settingsPhoneAutomationUnreadable({ summary: counts }) : counts;
}
