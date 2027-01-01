import type { Listing } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import { CHANGES_FILE } from "@shared/versionNotes";
import { boundedBytes } from "./keptPublicFile";
import { publicFileAddress } from "./listingPictures";

/**
 * What an item's author says of its versions (docs/personal-panels.md,
 * "What a version brings"): the item's CHANGES.md at the commit its listing
 * names, read from GitHub's plain file host with the same request from every
 * install. A version whose file cannot be read simply has no note.
 */

const READ_TIMEOUT_MS = 5_000;
/** Hundreds of versions' notes; a longer file is read as none. */
const CHANGES_BYTES_MAX = 256 * 1024;

export class ListingNotes {
  /** A commit's file never changes, so one read serves until the app closes. */
  private readonly read = new Map<string, Promise<string | undefined>>();
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: { filesUrl: string; fetchImpl?: typeof fetch }) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The newest version's CHANGES.md, or undefined when it has none or it could not be read now. */
  changes(listing: Listing): Promise<string | undefined> {
    const address = publicFileAddress(this.options.filesUrl, listing, CHANGES_FILE);
    const known = this.read.get(address);
    if (known) return known;
    const asked = this.ask(address).catch((error: unknown) => {
      this.read.delete(address);
      console.warn(
        `[infinitary] what ${listing.id} ${newestListed(listing).version} brings could not be read:`,
        error,
      );
      return undefined;
    });
    this.read.set(address, asked);
    return asked;
  }

  private async ask(address: string): Promise<string | undefined> {
    const response = await this.fetchImpl(address, {
      headers: { "User-Agent": "infinitary" },
      redirect: "error",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await boundedBytes(response, CHANGES_BYTES_MAX)).toString("utf8");
  }
}
