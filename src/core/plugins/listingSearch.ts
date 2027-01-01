import {
  LISTED_EACH_ROWS,
  LISTED_ROWS,
  type ListedAdds,
  type ListedAsk,
  type ListedOrder,
  type Listing,
  sameLogin,
} from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import { versionNote } from "@shared/versionNotes";

/**
 * The one search of the public list (docs/personal-panels.md, "Finding one"):
 * every window and the first mate's `community.listings` read ask it,
 * so the same words find the same items in the same order everywhere.
 *
 * With no words, the item first listed latest comes first, so a new version
 * never moves an item. With words, an item is found when it holds all of them,
 * or, when nothing does, as many as any holds come first; between equals, words
 * in the name come before the line, the line before the author or id, and then
 * the newest. An item's id settles what is left, so no two items tie.
 *
 * Asked for the most added or the most recently updated, the same items are
 * found, and that figure settles the order in place of where the words are.
 */

type Kind = Listing["kind"];

/** An item with the words it is found by, ready to compare. */
type Entry = {
  listing: Listing;
  /** The day it was first listed. */
  day: string;
  /** The day its newest version was listed, as the number 20261223. */
  updated: number;
  /** What a word is looked for in, from the closest place to the last. */
  places: readonly [name: string, line: string, rest: string];
};

/** Where an item stands in one search's order. */
type Rank = {
  /** How many of the words it holds. */
  held: number;
  /** What the asked order counts, greatest first; 0 in the newest and best match orders. */
  figure: number;
  /** The last of its places needed to hold them; 0 where a figure orders. */
  place: number;
  day: string;
  id: string;
};

/** Not withdrawn, newest first; made once for each reading of the list. */
const offeredOf = new WeakMap<readonly Listing[], readonly Entry[]>();

function offered(listings: readonly Listing[]): readonly Entry[] {
  const made = offeredOf.get(listings);
  if (made) return made;
  const entries = listings
    .filter((one) => !one.withdrawn)
    .map((listing): Entry => {
      const { id, name, description, author, versions } = listing;
      return {
        listing,
        day: versions[0]?.listedOn ?? "",
        updated: Number(newestListed(listing).listedOn.replaceAll("-", "")),
        places: [name.toLowerCase(), description.toLowerCase(), `${author} ${id}`.toLowerCase()],
      };
    })
    .sort((a, b) => inOrder(newestRank(a), newestRank(b)));
  offeredOf.set(listings, entries);
  return entries;
}

const newestRank = ({ day, listing }: Entry): Rank => ({
  held: 0,
  figure: 0,
  place: 0,
  day,
  id: listing.id,
});

function inOrder(a: Rank, b: Rank): number {
  return (
    b.held - a.held ||
    b.figure - a.figure ||
    a.place - b.place ||
    later(a.day, b.day) ||
    (a.id < b.id ? -1 : +(a.id > b.id))
  );
}

/** Days are written `2026-12-23`, so the later one is the greater text. */
const later = (a: string, b: string) => (a > b ? -1 : +(a < b));

/** What an order counts of an item, or undefined in the newest and best match orders. */
type Figure = ((entry: Entry) => number) | undefined;

function rankOf(entry: Entry, words: readonly string[], figure: Figure): Rank {
  const rank = newestRank(entry);
  for (const word of words) {
    const place = entry.places.findIndex((text) => text.includes(word));
    if (place < 0) continue;
    rank.held += 1;
    rank.place = Math.max(rank.place, place);
  }
  return figure ? { ...rank, figure: figure(entry), place: 0 } : rank;
}

/** The letter a place marks its order's figure with, which `listedAskSchema` admits. */
const MARKS = { added: "a", updated: "u" } as const;

function placeOf({ held, figure, place, day, id }: Rank, order: ListedOrder): string {
  const counted = order === "newest" ? "" : `${MARKS[order]}${figure}.`;
  return `${held}.${place}.${counted}${day}.${id}`;
}

/** A place as `placeOf` wrote it, which `listedAskSchema` admits no other form of. */
function placeAt(text: string): { rank: Rank; order: ListedOrder } {
  const [held, place, ...rest] = text.split(".");
  const counted = rest.length > 2 ? rest.shift() : undefined;
  const [day = "", id = ""] = rest;
  const rank = {
    held: Number(held),
    place: Number(place),
    figure: Number(counted?.slice(1) ?? 0),
    ...{ day, id },
  };
  if (counted === undefined) return { rank, order: "newest" };
  return { rank, order: counted.startsWith(MARKS.added) ? "added" : "updated" };
}

export type ListedPage = {
  shared: Record<Kind, number>;
  found: Record<Kind, number>;
  listings: Listing[];
  next?: string;
};

/**
 * `adds` holds each item's adds as last read, an item without any left out; null when none ever
 * were, so the most added cannot be told and they come as if no order were chosen.
 */
export function searchListed(
  listings: readonly Listing[],
  { words: typed, kind, order: chosen = "newest", after, each }: Omit<ListedAsk, "read">,
  adds: ReadonlyMap<string, ListedAdds> | null = null,
): ListedPage {
  const all = offered(listings);
  const words = [...new Set(typed.toLowerCase().split(/\s+/).filter(Boolean))];
  const asked = kind ? all.filter(({ listing }) => listing.kind === kind) : all;
  // Reading on keeps the order it began in, so whoever holds a place needs to name no order.
  const from = after === undefined ? undefined : placeAt(after);
  const order = from?.order ?? (chosen === "added" && !adds ? "newest" : chosen);
  const figure: Figure = {
    newest: undefined,
    added: ({ listing }: Entry) => adds?.get(listing.id)?.total ?? 0,
    updated: ({ updated }: Entry) => updated,
  }[order];
  let ranked = asked.map((entry) => ({ entry, rank: rankOf(entry, words, figure) }));
  if (words.length > 0) {
    ranked = ranked.filter(({ rank }) => rank.held > 0);
    // Someone reading on through the closest keeps them, though an item holding every word was
    // listed since.
    const readsClosest = from !== undefined && from.rank.held < words.length;
    if (!readsClosest && ranked.some(({ rank }) => rank.held === words.length))
      ranked = ranked.filter(({ rank }) => rank.held === words.length);
  }
  if (words.length > 0 || figure) ranked.sort((a, b) => inOrder(a.rank, b.rank));
  const found = ranked.map(({ entry }) => entry);
  const counts = { shared: perKind(all), found: perKind(found) };
  if (each) {
    const first = (one: Kind) =>
      found
        .flatMap(({ listing }) => (listing.kind === one ? [listing] : []))
        .slice(0, LISTED_EACH_ROWS);
    return { ...counts, listings: [...first("runbook"), ...first("panel")] };
  }
  // Continued from the last row's own place in the order, not a count of rows: a list read again
  // between two pages may have gained or lost items before it.
  const rest = from ? ranked.filter(({ rank }) => inOrder(from.rank, rank) < 0) : ranked;
  const page = rest.slice(0, LISTED_ROWS);
  const last = page.at(-1);
  return {
    ...counts,
    listings: page.map(({ entry }) => entry.listing),
    ...(last && rest.length > page.length ? { next: placeOf(last.rank, order) } : {}),
  };
}

function perKind(entries: readonly Entry[]): Record<Kind, number> {
  const runbook = entries.reduce((sum, one) => sum + +(one.listing.kind === "runbook"), 0);
  return { runbook, panel: entries.length - runbook };
}

/** A found listing without its older versions, which no reader of a row needs. */
export function listedRow(listing: Listing) {
  const { id, kind, name, description, author, repository, folder, license } = listing;
  const { version, commit } = newestListed(listing);
  return {
    ...{ id, kind, name, description, author, repository, license },
    ...(folder === undefined ? {} : { folder }),
    version,
    commit,
  };
}

/** What an item's page says of its listing beyond the row: its versions newest first with their notes, and a withdrawal. */
export function listedHistory({ versions, withdrawn }: Listing, changes = "") {
  return {
    versions: versions
      .map(({ version, listedOn }) => {
        const note = versionNote(changes, version);
        return { version, listedOn, ...(note ? { note } : {}) };
      })
      .reverse(),
    ...(withdrawn ? { withdrawn } : {}),
  };
}

/** The same author's other offered items, newest first. */
export function moreBy(listings: readonly Listing[], item: Listing): Listing[] {
  return offered(listings)
    .map(({ listing }) => listing)
    .filter((one) => one.id !== item.id && sameLogin(one.author, item.author));
}
