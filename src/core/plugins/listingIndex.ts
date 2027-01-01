import { type Listing, type ListingsView, readListingIndex } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import { STAR_PROJECT } from "@shared/releaseTracking";
import { type KeptAnswer, KeptPublicFile } from "./keptPublicFile";

/**
 * The public list of panels and runbooks people share, as this home reads it
 * (docs/personal-panels.md, "Adding a listed one"): one static file GitHub
 * serves from the `registry` branch, read once a day and whenever an add or
 * a person asks. The request is the same from every install - no account, no
 * identifier and no count (docs/sharing.md, "The shared list") - and what it
 * answered last stays on disk (./keptPublicFile.ts).
 */

export const LISTINGS_URL = `https://raw.githubusercontent.com/${STAR_PROJECT}/registry/index.json`;

export const LISTINGS_REFRESH_MS = 24 * 60 * 60 * 1000;

export type ListingIndexOptions = {
  /** The file the last answer is kept in; this reader is its one writer. */
  file: string;
  url?: string;
  fetchImpl?: typeof fetch;
  now: () => number;
  /** Hears each answer read, before whoever asked for it does (./addedListings.ts). */
  read?: (listings: readonly Listing[]) => Promise<void>;
};

/** One listing as an add takes it: the version, and the one commit it names. */
export type ListedVersion = {
  listing: Listing;
  version: Listing["versions"][number];
};

/** Why nothing is added: no answer within a day, one this app cannot read, or what the index says. */
export type NotListed = "out-of-reach" | "unreadable" | "unlisted" | "withdrawn" | "moved";
export type ListedAnswer = ListedVersion | { why: NotListed };

export class ListingIndex {
  private readonly file: KeptPublicFile<Listing[]>;

  constructor(private readonly options: ListingIndexOptions) {
    const { file, url, fetchImpl, now, read } = options;
    this.file = new KeptPublicFile({
      file,
      url: url ?? LISTINGS_URL,
      // i18n-exempt: a log line's words
      what: "the shared list",
      parse: readListingIndex,
      fetchImpl,
      now,
      ...(read ? { heard: read } : {}),
    });
  }

  /** Hands the last kept answer to `read` again, as at a start. */
  async hearKept(): Promise<void> {
    const kept = await this.file.last();
    if (kept) await this.options.read?.(kept.value);
  }

  /** The daily read: asks only when the last answer is a day old, or never came. */
  async refreshDaily(): Promise<void> {
    if (!(await this.current())) await this.file.ask();
  }

  /** The listings, asked for again first when `fresh`, else only when a day old. */
  async view(fresh: boolean): Promise<ListingsView> {
    if (fresh) await this.file.askNow();
    else await this.refreshDaily();
    return this.keptView();
  }

  /** The listings as last read, asking for nothing, with how that reading went. */
  async keptView(): Promise<ListingsView> {
    const kept = await this.file.last();
    return { state: this.file.state, readAt: kept?.readAt ?? null, listings: kept?.value ?? [] };
  }

  /** The listings as last read, asking for nothing, or null when none ever were. */
  async held(): Promise<readonly Listing[] | null> {
    return (await this.file.last())?.value ?? null;
  }

  /** The newest version an add of `id` takes, by an index asked for now. */
  async newest(id: string): Promise<ListedAnswer> {
    const listing = await this.listed(id);
    return "why" in listing ? listing : { listing, version: newestListed(listing) };
  }

  /**
   * Whether `id` still lists `version` at `commit`, by an index asked for now:
   * the click's second look at an add its card already describes.
   */
  async still(id: string, version: string, commit: string): Promise<ListedAnswer> {
    const listing = await this.listed(id);
    if ("why" in listing) return listing;
    const now = listing.versions.find((one) => one.version === version);
    return now?.commit === commit ? { listing, version: now } : { why: "moved" };
  }

  private async listed(id: string): Promise<Listing | { why: NotListed }> {
    await this.file.askNow();
    // An answer past its day may miss a withdrawal, so nothing is added by it.
    const listings = (await this.current())?.value;
    if (!listings) return { why: this.file.state === "unreadable" ? "unreadable" : "out-of-reach" };
    const listing = listings.find((one) => one.id === id);
    if (!listing) return { why: "unlisted" };
    return listing.withdrawn ? { why: "withdrawn" } : listing;
  }

  private async current(): Promise<KeptAnswer<Listing[]> | null> {
    const kept = await this.file.last();
    if (!kept) return null;
    // A clock set back leaves an answer from the future, whose age says nothing.
    const age = this.options.now() - kept.readAt;
    return age >= 0 && age < LISTINGS_REFRESH_MS ? kept : null;
  }
}
