import type { MergeEffect, SettleEffect } from "./cardEffects.ts";
import type { CardAction } from "./cards.ts";

/** What a saved card action asks the host for, apart from the effects' schemas (cardEffects.ts), which reach the host's own operations. */

/**
 * The merge a card action asks for, if any (INF-2744). A card saved before
 * the one merge effect reads as it: its settle merge as a merge of the
 * task's current change that closes it, its `request_merge` as a merge of
 * that review that continues it, as each one meant then.
 */
export function mergeEffectOf(action: { effect?: unknown }): MergeEffect | undefined {
  const effect = action.effect as
    | { kind?: string; mode?: string; review?: unknown; proceedWithOpen?: true }
    | undefined;
  if (effect?.kind === "merge") return effect as MergeEffect;
  if (effect?.kind === "settle" && effect.mode === "merge")
    return {
      kind: "merge",
      after: "close",
      ...(effect.proceedWithOpen ? { proceedWithOpen: true as const } : {}),
    };
  if (effect?.kind === "request_merge" && typeof effect.review === "string")
    return { kind: "merge", review: effect.review, after: "continue" };
  return undefined;
}

/** The discard a card action asks for, if any. */
export function settleEffectOf(action: Pick<CardAction, "effect">): SettleEffect | undefined {
  return action.effect?.kind === "settle" ? action.effect : undefined;
}
