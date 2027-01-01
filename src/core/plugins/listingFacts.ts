import { join } from "node:path";
import {
  type ListedAdds,
  type ListedHolds,
  type Listing,
  listedAddsSchema,
  listedHoldsSchema,
  listingCommitSchema,
  listingSchema,
} from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import { z } from "zod";
import { KeptPublicFile } from "./keptPublicFile";
import { LISTINGS_REFRESH_MS } from "./listingIndex";

/**
 * What the public registry says of its items beside the list itself
 * (docs/personal-panels.md, "How many adds"): `adds.json`, how many times each
 * was added, and `details.json`, what each runbook holds. Both are read as the
 * list is, the same file for every install, and a home that has neither shows
 * its lists without them.
 */

const file = z.looseObject({ version: z.literal(1), items: z.array(z.unknown()) });

/** Each line this version of the app can read, by its item's id; one it cannot hides no other. */
function readItems<T extends { id: string }>(
  value: unknown,
  line: z.ZodType<T>,
): ReadonlyMap<string, T> | null {
  const read = file.safeParse(value);
  if (!read.success) return null;
  return new Map(
    read.data.items.flatMap((one) => {
      const item = line.safeParse(one);
      return item.success ? [[item.data.id, item.data] as const] : [];
    }),
  );
}

const { id } = listingSchema.shape;
const addsLine = listedAddsSchema.extend({ id });
const holdsLine = listedHoldsSchema.extend({ id, commit: listingCommitSchema });

/** An item the totals leave out was added fewer than ten times. */
const FEW: ListedAdds = { total: 0, month: 0 };

export type ListedFacts = {
  /** Each item's adds as last read, or null when they never were. */
  adds: ReadonlyMap<string, ListedAdds> | null;
  /** What the lists show of an item beside its listing. */
  of: (listing: Listing) => { adds?: ListedAdds; holds?: ListedHolds };
};

export class ListingFacts {
  private readonly adds: KeptPublicFile<ReadonlyMap<string, ListedAdds>>;
  private readonly holds: KeptPublicFile<ReadonlyMap<string, z.infer<typeof holdsLine>>>;
  private readonly now: () => number;

  constructor(options: {
    /** The folder both last answers are kept in. */
    dir: string;
    /** The list's own address: the registry writes both files beside it. */
    listUrl: string;
    fetchImpl?: typeof fetch;
    now: () => number;
  }) {
    const { dir, listUrl, fetchImpl, now } = options;
    const beside = (name: string) => ({
      file: join(dir, name),
      url: new URL(name, listUrl).href,
      ...{ fetchImpl, now },
    });
    this.now = now;
    this.adds = new KeptPublicFile<ReadonlyMap<string, ListedAdds>>({
      ...beside("adds.json"),
      // i18n-exempt: a log line's words
      what: "the shared list's add totals",
      parse: (value) => readItems(value, addsLine),
    });
    this.holds = new KeptPublicFile({
      ...beside("details.json"),
      // i18n-exempt: a log line's words
      what: "what shared runbooks hold",
      parse: (value) => readItems(value, holdsLine),
    });
  }

  /** Asks for both again: now, or each only when its last answer is a day old. */
  async refresh(when: "now" | "daily"): Promise<void> {
    await Promise.all(
      [this.adds, this.holds].map(async (one) => {
        if (when === "now") return one.askNow();
        const kept = await one.last();
        // A clock set back leaves an answer from the future, whose age says nothing.
        const age = kept ? this.now() - kept.readAt : -1;
        if (age < 0 || age >= LISTINGS_REFRESH_MS) await one.ask();
      }),
    );
  }

  /** Both as last read, asking for nothing. */
  async held(): Promise<ListedFacts> {
    const [adds, holds] = (await Promise.all([this.adds.last(), this.holds.last()])).map(
      (kept) => kept?.value ?? null,
    ) as [ListedFacts["adds"], ReadonlyMap<string, z.infer<typeof holdsLine>> | null];
    return {
      adds,
      of: (listing) => {
        const { total, month } = adds?.get(listing.id) ?? FEW;
        const held = listing.kind === "runbook" ? holds?.get(listing.id) : undefined;
        // A count of an earlier version's files says nothing of the version an add takes.
        const now = held?.commit === newestListed(listing).commit ? held : undefined;
        return {
          ...(adds ? { adds: { total, month } } : {}),
          ...(now
            ? { holds: { skills: now.skills, cardParts: now.cardParts, panels: now.panels } }
            : {}),
        };
      },
    };
  }
}
