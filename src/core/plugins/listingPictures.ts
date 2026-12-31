import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import {
  LISTED_PICTURE_BYTES_MAX,
  type Listing,
  listedPictureSchema,
  listingCommitSchema,
} from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import {
  PANEL_PREVIEW_THEMES,
  type PanelPreviewTheme,
  panelPreviewFile,
} from "@shared/panelPreviewFiles";
import { z } from "zod";
import { AnswerTooBig, boundedBytes, KeptPublicFile, writeWhole } from "./keptPublicFile";

/**
 * The pictures of shared panels (docs/personal-panels.md, "A panel's picture"). The registry's
 * `details.json` records each picture's fingerprint at the commit it checked; the picture itself stays in
 * its author's repository. This home reads one from GitHub's plain file host when a window comes to draw
 * it, hands it over only when its bytes have the fingerprint recorded for the listed version, and keeps it
 * under that fingerprint. The request is the same from every install, as the list's own is.
 */

export const PUBLIC_FILES_URL = "https://raw.githubusercontent.com/";

/** The kept pictures' most bytes together: about two hundred at the largest a picture may be. */
export const PICTURES_KEPT_BYTES = 64 * 1024 * 1024;
const READ_TIMEOUT_MS = 15_000;

export type RecordedPicture = {
  theme: PanelPreviewTheme;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
};

const pictureSchema = listedPictureSchema
  .omit({ theme: true })
  .extend({ path: z.string(), bytes: z.int().positive().max(LISTED_PICTURE_BYTES_MAX) });

const entrySchema = z.object({
  id: z.string(),
  commit: listingCommitSchema,
  pictures: z.array(z.unknown()).default([]),
  takenDown: z.array(z.string()).default([]),
});

type Entry = { commit: string; pictures: RecordedPicture[] };

/** What the file says of each listing, or null for a file of a version this app does not know. */
export function readListingDetails(value: unknown): ReadonlyMap<string, Entry> | null {
  const file = z
    .looseObject({ version: z.literal(1), items: z.array(z.unknown()) })
    .safeParse(value);
  if (!file.success) return null;
  const entries = new Map<string, Entry>();
  for (const one of file.data.items) {
    const entry = entrySchema.safeParse(one);
    if (!entry.success) continue;
    const { id, commit, takenDown } = entry.data;
    const pictures = PANEL_PREVIEW_THEMES.flatMap((theme) => {
      const read = entry.data.pictures
        .map((picture) => pictureSchema.safeParse(picture))
        .find(({ data }) => data?.path === panelPreviewFile(theme))?.data;
      if (!read || takenDown.includes(read.sha256)) return [];
      const { path: _path, ...picture } = read;
      return [{ theme, ...picture }];
    });
    entries.set(id, { commit, pictures });
  }
  return entries;
}

const fingerprint = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** One file of a listed item at the commit its newest version names, on the plain file host. */
export function publicFileAddress(filesUrl: string, listing: Listing, file: string): string {
  const at = [
    // Its author names the folder, so each part is only ever a name.
    ...new URL(listing.repository).pathname.slice(1).split("/"),
    newestListed(listing).commit,
    ...(listing.folder?.split("/") ?? []),
    file,
  ];
  return filesUrl + at.map(encodeURIComponent).join("/");
}

export type ListingPicturesOptions = {
  /** Holds the kept `details.json` and the pictures; this class is its one writer. */
  dir: string;
  detailsUrl: string;
  /** GitHub's plain file host, ending in `/`. */
  filesUrl: string;
  now: () => number;
  fetchImpl?: typeof fetch;
  keptBytes?: number;
};

export class ListingPictures {
  private readonly details: KeptPublicFile<ReadonlyMap<string, Entry>>;
  private readonly fetchImpl: typeof fetch;
  private readonly reading = new Map<string, Promise<Buffer | null>>();
  /** Pictures whose bytes were not the recorded ones, not asked for again before the details are. */
  private readonly mismatched = new Set<string>();

  constructor(private readonly options: ListingPicturesOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.details = new KeptPublicFile({
      file: join(options.dir, "details.json"),
      url: options.detailsUrl,
      // i18n-exempt: a log line's words
      what: "what the shared panels' pictures are",
      parse: readListingDetails,
      fetchImpl: options.fetchImpl,
      now: options.now,
    });
  }

  /** Reads now what the pictures are. */
  async refresh(): Promise<void> {
    this.mismatched.clear();
    await this.details.askNow();
  }

  /** Each listing's pictures at the version it lists now, from what was last read. */
  async recorded(): Promise<(listing: Listing) => readonly RecordedPicture[]> {
    const entries = (await this.details.last())?.value;
    return (listing) => {
      if (listing.kind !== "panel" || listing.withdrawn) return [];
      const entry = entries?.get(listing.id);
      return entry?.commit === newestListed(listing).commit ? entry.pictures : [];
    };
  }

  /** The picture's bytes, or null unless they are exactly the ones recorded for the listed version. */
  async read(listing: Listing, sha256: string): Promise<Buffer | null> {
    const picture = (await this.recorded())(listing).find((one) => one.sha256 === sha256);
    if (!picture) return null;
    // Another item may record the same picture and hold other bytes, so each is asked for itself.
    const which = `${listing.id} ${sha256}`;
    const underway = this.reading.get(which);
    if (underway) return underway;
    const read = this.readOnce(listing, picture, which).finally(() => this.reading.delete(which));
    this.reading.set(which, read);
    return read;
  }

  private async readOnce(
    listing: Listing,
    picture: RecordedPicture,
    which: string,
  ): Promise<Buffer | null> {
    const { sha256, bytes, theme } = picture;
    const file = join(this.options.dir, `${sha256}.png`);
    const kept = await readFile(file).catch(() => undefined);
    if (kept && fingerprint(kept) === sha256) {
      // The oldest used go first when the folder is full.
      const now = new Date(this.options.now());
      await utimes(file, now, now).catch(() => undefined);
      return kept;
    }
    if (this.mismatched.has(which)) return null;
    const address = publicFileAddress(this.options.filesUrl, listing, panelPreviewFile(theme));
    let found: Buffer | undefined;
    try {
      const response = await this.fetchImpl(address, {
        headers: { "User-Agent": "infinitary" },
        redirect: "error",
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      found = await boundedBytes(response, bytes);
    } catch (error) {
      // A longer file is another file than the one listed, however often it is asked for.
      if (!(error instanceof AnswerTooBig)) {
        console.warn(`[infinitary] the picture of ${listing.id} could not be read:`, error);
        return null;
      }
    }
    if (!found || fingerprint(found) !== sha256) {
      this.mismatched.add(which);
      console.warn(`[infinitary] the picture of ${listing.id} is not the one the list records`);
      return null;
    }
    await this.keep(file, found).catch((error: unknown) => {
      console.warn("[infinitary] a shared panel's picture could not be kept:", error);
    });
    return found;
  }

  private async keep(file: string, bytes: Buffer): Promise<void> {
    await writeWhole(file, bytes);
    const { dir, now, keptBytes = PICTURES_KEPT_BYTES } = this.options;
    const when = new Date(now());
    await utimes(file, when, when);
    const names = (await readdir(dir)).filter((name) => /^[0-9a-f]{64}\.png$/.test(name));
    const held = await Promise.all(
      names.map(async (name) => {
        const path = join(dir, name);
        const facts = await stat(path).catch(() => undefined);
        return { path, size: facts?.size ?? 0, usedAt: facts?.mtimeMs ?? 0 };
      }),
    );
    let total = held.reduce((sum, { size }) => sum + size, 0);
    for (const { path, size } of held.sort((a, b) => a.usedAt - b.usedAt)) {
      if (total <= keptBytes) break;
      if (path === file) continue;
      await rm(path, { force: true });
      total -= size;
    }
  }
}
