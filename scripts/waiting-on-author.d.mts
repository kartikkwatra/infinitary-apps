import type { MarkedItem } from "./intake/discord-mark.mjs";
import type { Turn } from "./intake/whose-turn.mjs";

export const REMIND_DAYS: number;
export const CLOSE_DAYS: number;
/** An item as GitHub lists it; a Discord issue is known by its body and labels. */
type Waiting = MarkedItem & { user: { login: string }; pull_request?: unknown };
/** The one reminder an item waiting on its author gets. */
export function reminderComment(item: Waiting, turn?: { why?: string; url?: string }): string;
/** The note an item gets as it closes. */
export function closeComment(item: Waiting): string;
/** What a reviewed pull request that lacks only main gets instead of a reminder or a close. */
export function handBackComment(head: string): string;
/** What the timer owes an item now, or null while nothing is due; every time is in milliseconds. */
export function stepDue(facts: {
  now: number;
  since: number | null;
  reminded: number | null;
  turn: Turn | null;
  onlyMain: boolean;
}): "remind" | "close" | "hand back" | "pass over" | null;
/** When an item started waiting, from its timeline, as milliseconds; null when the label's addition is not found. */
export function waitingSince(item: Omit<MarkedItem, "user"> & { user?: { id: number; login?: string } }, timeline: readonly unknown[]): number | null;
/** Runs once and returns the items it reminded, closed and gave back to the maintainers, those due one that no longer wait on their author, and those GitHub refused. */
export function tick(script: {
  github: unknown;
  context: unknown;
  core: { info(text: string): void; setFailed(why: string): void };
  now?: () => Date;
}): Promise<{ reminded: number[]; closed: number[]; handedBack: number[]; passed: number[]; failed: number[] }>;
