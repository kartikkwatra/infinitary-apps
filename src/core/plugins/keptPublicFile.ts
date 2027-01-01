import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

/**
 * One file of the public registry as this home keeps it: read from GitHub's plain file host with the same
 * request from every install, kept on disk so a start with no network still has it, and not sent again
 * while it has not changed. The list (./listingIndex.ts), its add totals and contents (./listingFacts.ts)
 * and what its pictures are (./listingPictures.ts) are each one of these; this class is the one writer
 * of the kept file.
 */

/** A person waits on some of these reads, so a silent network gives up soon. */
const READ_TIMEOUT_MS = 10_000;
/** An answer past it is no registry file; scripts/limits-ledger.ts says what the size holds. */
const FILE_BYTES_CAP = 16 * 1024 * 1024;

/** The name GitHub gives one version of the file, as its `ETag` header writes it. */
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/;

const keptSchema = z.object({
  readAt: z.number(),
  index: z.unknown(),
  etag: z.string().regex(ETAG).optional().catch(undefined),
});
type KeptFile = z.infer<typeof keptSchema>;
export type KeptAnswer<T> = { readAt: number; value: T };
type Kept<T> = KeptFile & KeptAnswer<T>;

export type PublicFileState = "ready" | "out-of-reach" | "unreadable";

export type KeptPublicFileOptions<T> = {
  /** The file the last answer is kept in. */
  file: string;
  url: string;
  /** What the file is, for the log. */
  what: string;
  /** Reads the file's JSON, or null for one this version of the app cannot read. */
  parse: (value: unknown) => T | null;
  fetchImpl?: typeof fetch | undefined;
  now: () => number;
  /** Hears each answer read, before whoever asked for it does. */
  heard?: (value: T) => Promise<void>;
};

export class KeptPublicFile<T> {
  private readonly fetchImpl: typeof fetch;
  private kept: Promise<Kept<T> | null> | undefined;
  private asking: Promise<void> | undefined;
  private went: PublicFileState = "ready";

  constructor(private readonly options: KeptPublicFileOptions<T>) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** How the last ask went; either of the last two states keeps the answer before it. */
  get state(): PublicFileState {
    return this.went;
  }

  /** The last answer, asking for nothing. */
  last(): Promise<KeptAnswer<T> | null> {
    return this.lastKept();
  }

  private lastKept(): Promise<Kept<T> | null> {
    this.kept ??= this.readKept();
    return this.kept;
  }

  /** The file is kept as it came and read again here, so an update that knows more reads more of it. */
  private async readKept(): Promise<Kept<T> | null> {
    try {
      const kept = keptSchema.parse(JSON.parse(await readFile(this.options.file, "utf8")));
      const value = this.options.parse(kept.index);
      return value === null ? null : { ...kept, value };
    } catch {
      return null;
    }
  }

  /** An answer asked for no earlier than this call: one already on its way may be older than what changed. */
  async askNow(): Promise<void> {
    await this.asking;
    await this.ask();
  }

  ask(): Promise<void> {
    this.asking ??= this.askOnce().finally(() => {
      this.asking = undefined;
    });
    return this.asking;
  }

  private async askOnce(): Promise<void> {
    // Loaded before the answer replaces it, or a slow first read could put the older one back.
    const last = await this.lastKept();
    const readAt = this.options.now();
    let text: string;
    let etag: string | undefined;
    try {
      const response = await this.fetchImpl(this.options.url, {
        headers: {
          "User-Agent": "infinitary",
          ...(last?.etag ? { "If-None-Match": last.etag } : {}),
        },
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (response.status === 304 && last) {
        await this.keep({ ...last, readAt });
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      text = (await boundedBytes(response, FILE_BYTES_CAP)).toString("utf8");
      const named = response.headers.get("etag");
      etag = named && ETAG.test(named) ? named : undefined;
    } catch (error) {
      this.went = "out-of-reach";
      console.warn(`[infinitary] ${this.options.what} could not be read:`, error);
      return;
    }
    let index: unknown;
    try {
      index = JSON.parse(text);
    } catch {
      index = undefined;
    }
    const value = this.options.parse(index);
    if (value === null) {
      this.went = "unreadable";
      return;
    }
    await this.keep({ readAt, index, ...(etag ? { etag } : {}), value });
  }

  private async keep(kept: Kept<T>): Promise<void> {
    this.went = "ready";
    this.kept = Promise.resolve(kept);
    const { value, ...file } = kept;
    await writeWhole(this.options.file, JSON.stringify(file)).catch((error: unknown) => {
      console.warn(`[infinitary] ${this.options.what} could not be kept:`, error);
    });
    await this.options.heard?.(value);
  }
}

/** Written beside and renamed into place, so a reader never finds half a file. */
export async function writeWhole(file: string, bytes: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const whole = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(whole, bytes);
    await rename(whole, file);
  } finally {
    await rm(whole, { force: true });
  }
}

export class AnswerTooBig extends Error {}

/** The answer's bytes, given up on as soon as they pass `cap`. */
export async function boundedBytes(response: Response, cap: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of response.body ?? []) {
    bytes += part.byteLength;
    // i18n-exempt: a log line's words
    if (bytes > cap) throw new AnswerTooBig("the answer is too big");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
