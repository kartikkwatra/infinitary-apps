import { randomBytes } from "node:crypto";
import { type Listing, type ListingsView, newestListed } from "@shared/listings";
import { fencedAnswer } from "@shared/outsideData";
import { z } from "zod";

/**
 * The first mate's search of the public list of shared panels and runbooks
 * (docs/personal-panels.md, "Adding a listed one"), read through `app_state`.
 * Anyone can write a listing's name and description, so every word of one
 * arrives between marks its writer could not forge, as data from outside
 * (docs/integrations.md, "Data from outside"), each held to its schema's
 * length. Which listing the captain means stays the first mate's judgment.
 */

export const LISTINGS_READ = "community.listings";
/** The label a listing's words are marked with. */
export const LISTINGS_FENCE = "shared-list";
/** What one answer holds; past it the answer asks for closer words. */
const SEARCH_ROWS = 20;

export const listingSearchArgs = z.strictObject({
  text: z.string().max(80).optional(),
  kind: z.enum(["panel", "runbook"]).optional(),
});

export function searchListings(
  view: ListingsView,
  { text, kind }: z.infer<typeof listingSearchArgs>,
  at: number,
) {
  const words = [...new Set((text ?? "").toLowerCase().split(/\s+/).filter(Boolean))];
  const found = view.listings
    .filter((listing) => !listing.withdrawn && (!kind || listing.kind === kind))
    .map((listing) => ({ listing, hits: hitsIn(listing, words) }))
    .filter(({ hits }) => words.length === 0 || hits > 0)
    .sort((a, b) => b.hits - a.hits);
  const fence = { label: LISTINGS_FENCE, value: randomBytes(8).toString("hex"), at };
  return {
    // i18n-exempt: served to the first mate, a model, never shown
    ...(view.state === "ready" ? {} : { stale: STALE[view.state] }),
    readAt: view.readAt === null ? null : new Date(view.readAt).toISOString(),
    total: found.length,
    ...(found.length > SEARCH_ROWS
      ? // i18n-exempt: served to the first mate, a model, never shown
        { more: `${found.length - SEARCH_ROWS} more; narrow them with text` }
      : {}),
    ...(found.length > 0
      ? {
          listings: fencedAnswer(
            found
              .slice(0, SEARCH_ROWS)
              .map(({ listing }) => row(listing))
              .join("\n"),
            fence,
          ),
        }
      : {}),
  };
}

// i18n-exempt: served to the first mate, a model, never shown
const STALE = {
  "out-of-reach": "The list could not be read just now; this is the last reading.",
  unreadable: "This version of the app cannot read the newest list; this is the last reading.",
} as const;

/** How many of the words a listing's own id, name, description or author holds. */
function hitsIn({ id, name, description, author }: Listing, words: readonly string[]): number {
  const own = `${id} ${name} ${description} ${author}`.toLowerCase();
  return words.filter((word) => own.includes(word)).length;
}

function row(listing: Listing): string {
  const { id, kind, name, description, author, license, repository } = listing;
  const { version } = newestListed(listing);
  return JSON.stringify({ id, kind, name, description, author, version, license, repository });
}
