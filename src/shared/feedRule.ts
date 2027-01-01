import type { FmEvent } from "./events.ts";
import { FIRSTMATE_SESSION_ID } from "./firstmateSession.ts";

/** Which events change Activity, apart from the lines' words (feed.ts). */

/** Event types that can change Activity. */
export const FEED_EVENT_TYPES = [
  "task_event",
  "firstmate_note",
  "memory_noted",
  "personalized",
  "user_turn",
  "repo_setup",
  "repo_configured",
  "repo_runs_on",
  "repo_unregistered",
  "device_joined",
  "device_setup",
  "device_update",
  "device_connection",
  "device_left",
  "device_ability",
  "device_scheduler",
  "device_reset_removal",
  "server_silent",
  "stop_unasked",
  "device_signed_in",
  "device_signed_out",
  "turn_failed",
] as const satisfies readonly FmEvent["type"][];
type FeedEvent = Extract<FmEvent, { type: (typeof FEED_EVENT_TYPES)[number] }>;

const feedTypes: ReadonlySet<string> = new Set(FEED_EVENT_TYPES);

export function isFeedEvent(event: FmEvent): event is FeedEvent {
  return feedTypes.has(event.type);
}

/**
 * Whether an event writes an Activity line (`feedLineFrom`). It words
 * nothing, so code that only asks whether - the read catalog's re-run check,
 * which the preload bundles too - carries no message catalog with it.
 */
export function writesFeedLine(event: FeedEvent): boolean {
  switch (event.type) {
    case "task_event":
      // Already authored by the core from the record; the line is in
      // task_events, so the persistence seam must not record it again.
      return event.feed;
    case "personalized":
      // A settled run that came back where it started leaves no line.
      return !event.run?.withdrawn;
    case "turn_failed":
      // The Firstmate's own failed turn has no task record, so it is the one
      // failed turn still authored here; a crewmate's lands on its timeline
      // (`failed` event) and reaches the feed as a task_event.
      // A cut-off the seat paused on is a designed path, not a problem: the
      // seat's own line says what stopped it and what is kept ("Firstmate
      // paused: ..."). One that paused nothing is an ordinary failure.
      // A conversation the provider refused to summarize is told once too: by
      // the line of the new conversation that takes over, or, when that one
      // already failed the same way, by its failure card.
      return event.taskId === FIRSTMATE_SESSION_ID && !event.paused && !event.summaryRefused;
    default:
      return true;
  }
}

/**
 * The run of lines an event's line belongs to, when it declares one
 * (`feedRunSchema`): the captain's settled run on one setting
 * (docs/orchestrator-contract.md, "Settled runs"), or a copy's count of what
 * it sent so far (docs/devices.md, "How far the copy has gone").
 */
export function feedRunOf(event: FmEvent): { id: string; withdrawn?: boolean } | undefined {
  return event.type === "personalized" ||
    event.type === "device_setup" ||
    event.type === "device_update"
    ? event.run
    : undefined;
}

/**
 * Whether an event changes what Activity holds: a line written or rewritten
 * in place (`feedLineFrom`), or a run's line withdrawn
 * (docs/orchestrator-contract.md, "Settled runs").
 */
export function changesFeed(event: FmEvent): boolean {
  return (isFeedEvent(event) && writesFeedLine(event)) || feedRunOf(event)?.withdrawn === true;
}
