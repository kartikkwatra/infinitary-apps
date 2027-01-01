import { mergeEffectOf, settleEffectOf } from "./cardActionEffects.ts";
import type { Card } from "./cards.ts";

/** What a card on the stack asks now, read from the card alone, apart from its schema (cards.ts). */

/**
 * Whether a card asks the captain something now, so its task lists under
 * Waiting on you: a card with choices whose author owes no reply and whose
 * Merge the host does not hold behind its change (`mergeHeldOn`). Eligibility
 * uses the shown version, never the pending durable head.
 */
export function isReadyDecision(card: Card): boolean {
  return !card.awaiting && card.actions.length > 0 && !mergeHeldOn(card);
}

/**
 * Whether the host holds a merge card's Merge behind its change
 * (`MERGE_HELD_MARK`, INF-4031): a newer version, a conflict or unpushed
 * commits. Its crewmate's next card brings the Merge back, so until then
 * the card waits on the crew and asks the captain nothing, though Discard
 * stays. Only the host writes the mark (`withoutHeldMark`).
 */
export function mergeHeldOn(card: { body?: string }): boolean {
  return card.body?.includes(MERGE_HELD_MARK) === true;
}

/** Marks the line on a merge card whose Merge the app holds behind a newer version (INF-4031). */
export const MERGE_HELD_MARK = "data-inf-merge-held";

/**
 * Whether the host writes its task's facts on a card's strip, which the
 * stage draws above the buttons: every merge card and one whose Merge it
 * holds (`MERGE_HELD_MARK`), a discard card, an independent review's card,
 * and the merge card of a task that merges on its own (INF-1219), which
 * carries the story's risk and no buttons - the risk rides only a merge
 * card, written by the host from the crewmate's story.
 */
export type FactsCard = Pick<Card, "actions" | "reviewTaskId" | "risk"> & { body?: string };

export function takesTaskFacts(card: FactsCard): boolean {
  if (
    card.reviewTaskId ||
    card.body?.includes(MERGE_HELD_MARK) ||
    card.actions.some((a) => a.sendDraft)
  )
    return true;
  if (card.actions.some((action) => settleEffectOf(action) || mergeEffectOf(action))) return true;
  return card.risk !== undefined && card.actions.length === 0;
}
