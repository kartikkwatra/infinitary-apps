import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import type { CustodyRead, CustodySlot, Purpose, RootKeys, SecretCustody } from "./custody";
import { canonical, sha256, writePrivateFile } from "./custody";

/** One kind of saved yes: its file, its digest's own custody item and its own key. */
export type SavedYesKind<T> = {
  file: string;
  head: CustodySlot;
  purpose: Purpose;
  /** The whole file: `record` as `recordOf` writes it, beside its `mac`. */
  schema: z.ZodType<{ record: Record<string, unknown>; mac: string }>;
  recordOf: (yeses: readonly T[]) => Record<string, unknown>;
  yesesOf: (record: Record<string, unknown>) => T[];
};

/**
 * The yeses of one kind on disk (docs/secrets.md, "Allow for this task", "For
 * this project"), so one lasts through restarts. An agent can write this
 * file, so it counts only while its digest is the one native custody holds:
 * an edited file, or an older one put back after a yes in it ended, covers
 * nothing.
 *
 * Every doubt reads as no yes, which asks the person again. It never marks
 * Secrets as tampered: losing a yes costs one card.
 */
export class SavedYeses<T> {
  private readonly path: string;
  private readonly none: string;
  private writing: Promise<unknown> = Promise.resolve();
  /** The digest both places hold; undefined while that is not known, so the next save writes. */
  private held: string | undefined;

  constructor(
    private readonly kind: SavedYesKind<T>,
    dir: string,
    private readonly keys: RootKeys,
    private readonly custody: SecretCustody,
  ) {
    this.path = join(dir, kind.file);
    this.none = this.digestOf([]);
  }

  async load(): Promise<T[]> {
    let head: CustodyRead;
    try {
      head = await this.custody.read(this.kind.head);
    } catch {
      return [];
    }
    if (head.kind === "absent") {
      // Nothing was ever kept; a start alone never adds an item to the system's store.
      this.held = this.none;
      return [];
    }
    if (head.kind !== "value") return [];
    const expected = head.bytes.toString("utf8");
    const saved = await this.read();
    if (saved && this.digestOf(saved) === expected) {
      this.held = expected;
      return saved;
    }
    // An ending whose digest custody refused leaves the older digest there,
    // which the older file would still match. Replace it now.
    await this.save(() => []);
    return [];
  }

  /**
   * Save what `current` holds when this save's turn comes, so saves that
   * overlap end on the newest facts. True once custody holds their digest: no
   * older file counts from then on, even when the disk refused the new one.
   */
  save(current: () => readonly T[]): Promise<boolean> {
    const next = this.writing.then(() => this.write(current()));
    this.writing = next;
    return next;
  }

  private recordText(yeses: readonly T[]): string {
    return canonical(this.kind.recordOf(yeses));
  }

  private digestOf(yeses: readonly T[]): string {
    return sha256(this.recordText(yeses));
  }

  private async write(yeses: readonly T[]): Promise<boolean> {
    const digest = this.digestOf(yeses);
    if (digest === this.held) return true;
    this.held = undefined;
    // Custody first: once it holds the new digest no older file counts, so a
    // stop before the file is written cannot bring an ended yes back.
    const headed = await this.custody.write(this.kind.head, Buffer.from(digest)).then(
      (result) => result === "stored",
      () => false,
    );
    // Tried even when custody refused: the two then disagree, and the next
    // start drops what the older digest still names.
    const filed = await this.file(yeses).then(
      () => true,
      () => false,
    );
    if (filed && headed) this.held = digest;
    return headed;
  }

  private async file(yeses: readonly T[]): Promise<void> {
    const text = this.recordText(yeses);
    const mac = this.keys.mac(this.kind.purpose, text);
    await writePrivateFile(this.path, canonical({ record: JSON.parse(text), mac }));
  }

  private async read(): Promise<T[] | undefined> {
    try {
      const saved = this.kind.schema.parse(JSON.parse(await readFile(this.path, "utf8")));
      return this.keys.verify(this.kind.purpose, canonical(saved.record), saved.mac)
        ? this.kind.yesesOf(saved.record)
        : undefined;
    } catch {
      return undefined;
    }
  }
}
