import { ALLOW_MENU } from "@shared/allowMenu";
import { BUILD_MENU } from "@shared/buildMenu";
import {
  BROUGHT_OVER_PICKS,
  type CardDraft,
  type CardDraftChanged,
  ENDED_CARD_DRAFTS,
} from "@shared/cardDrafts";
import { REVIEW_MODEL_MENU } from "@shared/reviewModels";
import { contractChange, listsChange } from "./contractChanges";

/**
 * The parts a card's draft gained after `card-drafts`, each with the change
 * that added it. A window from before a change reads a draft strictly, so one
 * draft holding the part would leave every draft unreadable there: it is sent
 * without it.
 */
const LATER_PARTS = [
  { part: "reviewModel", change: contractChange(REVIEW_MODEL_MENU) },
  { part: "unsentPicks", change: contractChange(ENDED_CARD_DRAFTS) },
  { part: "broughtOver", change: contractChange(BROUGHT_OVER_PICKS) },
  { part: "allow", change: contractChange(ALLOW_MENU) },
  { part: "buildSettings", change: contractChange(BUILD_MENU) },
] as const satisfies readonly { part: keyof CardDraft; change: unknown }[];

type LaterPart = (typeof LATER_PARTS)[number]["part"];

function unread(changes: readonly string[] | null | undefined): LaterPart[] {
  return LATER_PARTS.filter(({ change }) => !listsChange(changes, change)).map(({ part }) => part);
}

function without<T extends { [part in LaterPart]?: unknown }>(value: T, parts: LaterPart[]): T {
  if (!parts.some((part) => value[part] !== undefined)) return value;
  const kept = { ...value };
  for (const part of parts) delete kept[part];
  return kept;
}

/** One draft as a client reads it: without each part whose change its hello does not list. */
export function draftFor(
  draft: CardDraft,
  changes: readonly string[] | null | undefined,
): CardDraft {
  return without(draft, unread(changes));
}

/** A drafts read's or a draft change's answer, as `draftFor` sends each draft in it. */
export function draftsFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  const parts = unread(changes);
  if (parts.length === 0) return value;
  if (channel === "inf:cards:drafts" && Array.isArray(value))
    return value.map((draft: CardDraft) => without(draft, parts));
  if (
    channel === "inf:cards:draft" &&
    value &&
    typeof value === "object" &&
    "draft" in value &&
    value.draft
  ) {
    const answer = value as Extract<CardDraftChanged, { draft: CardDraft }>;
    return {
      ...answer,
      draft: without(answer.draft, parts),
      ...(answer.passed ? { passed: without(answer.passed, parts) } : {}),
    };
  }
  return value;
}
