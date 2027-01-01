import { BROUGHT_IN } from "@shared/listingShare";
import type { WriteAnswered } from "./deliveryWakes";

/**
 * What a crewmate hears after a click that only brings GitHub's changes into the captain's own copy
 * (docs/listing-share.md, "Bringing changes in"): it changes files here and sends nothing, so its
 * words never speak of sending.
 */
export function bringAnsweredWords(
  { ask, call, outcome, finish }: Pick<WriteAnswered, "ask" | "call" | "outcome" | "finish">,
  again: string,
  /** The host's reason as the clause that ends a sentence. */
  why: string,
): string {
  // i18n-exempt: a wake served to the crewmate's model
  const lead = `[fm-op] the captain's click on ask ${ask} (${call})`;
  if (outcome === "unknown")
    // i18n-exempt: a wake served to the crewmate's model
    return `${lead} stopped partway${why} Run ${finish}: it goes on from where it stopped, brings nothing in twice and needs no new click.`;
  if (outcome === "refused")
    // i18n-exempt: a wake served to the crewmate's model
    return `${lead} did not bring GitHub's changes in${why} To ask again, run ${again} and show its new card.`;
  // i18n-exempt: a wake served to the crewmate's model
  return `${lead} went through, once. ${BROUGHT_IN}`;
}
