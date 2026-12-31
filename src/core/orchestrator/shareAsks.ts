import type { ShareAskFacts } from "@shared/listingShare";
import type { WriteAsk } from "@shared/writeAsk";

/** What a kept ask shares, brings in or takes back (docs/listing-share.md), or undefined for any other write. */
export const shareIn = (ask: WriteAsk | undefined): ShareAskFacts | undefined =>
  ask && "share" in ask ? ask.share : undefined;

/**
 * The one pair of sends a card may hold: a bringing, and the version that
 * brings in the very same files before it is shared, so either click changes
 * the person's own copy the same way.
 */
export function oneBringing(asks: readonly (WriteAsk | undefined)[]): boolean {
  const shares = asks.map(shareIn);
  const only = shares.find((share) => share?.change === "bring")?.bring;
  const both = shares.find((share) => share?.change === "list")?.bring;
  return shares.length === 2 && only !== undefined && only.dir === both?.dir;
}
