import { type CopyState, type ShareItem, shareItemSchema } from "@shared/listingShare";
import { COPY_READ_FAILURES, copyChangeSchema } from "@shared/sharedCopies";
import { z } from "zod";
import type { AppDatabase } from "../storage/db";
import { prepared } from "../storage/statements";

/**
 * The one writer of `shared_copies` (docs/listing-share.md, "Linked
 * copies"): which listing belongs to which item, how both copies stood when
 * they were last level, and what GitHub last answered about the shared one.
 */

const filesSchema = z.record(z.string(), z.string());

const copyStateSchema = z.object({
  commit: z.string(),
  tree: z.string(),
  files: filesSchema,
  behind: filesSchema.optional(),
  brought: z.array(z.string()).optional(),
}) satisfies z.ZodType<CopyState>;

const keptChangeSchema = z.object({
  at: z.number(),
  /** The item's tree before the kept change and after it, both held by a ref in the workspace's git. */
  from: z.string(),
  to: z.string(),
  files: z.array(z.string()),
  changes: z.array(copyChangeSchema),
});
/** A change of the person's own they chose to keep to themself, which later versions leave out. */
export type KeptChange = z.infer<typeof keptChangeSchema>;

/** Names one kept change to the crewmate drafting a version, and in the share that lets it out. */
export const keptId = ({ from, to }: Pick<KeptChange, "from" | "to">): string =>
  `${from.slice(0, 7)}-${to.slice(0, 7)}`;

const readingSchema = z.object({
  at: z.number(),
  /** The default branch's commit then, and the shared folder's files at it. */
  commit: z.string(),
  files: filesSchema,
  /** The commits that changed the folder since `since`, the saved commit they were read against. */
  since: z.string(),
  changes: z.array(copyChangeSchema),
  proposed: z.object({ count: z.number(), url: z.string() }).optional(),
});
export type CopyReading = z.infer<typeof readingSchema>;

const factsSchema = z.object({
  /** By a share the app sent, a matching name, or the person's own choice. */
  by: z.enum(["share", "name", "choice"]),
  /** When the share it holds was made, or when the link was. */
  at: z.number(),
  author: z.string(),
  /** GitHub's number, which a rename keeps; null until GitHub named it. */
  repositoryId: z.number().nullable(),
  /** `owner/name`, as last known. */
  repository: z.string(),
  folder: z.string().optional(),
  /** The person's own copy when both were last level; null until the shared commit's day is known. */
  own: copyStateSchema.nullable(),
  /** The shared commit then; its files are null until GitHub was asked for them. */
  shared: z.object({ commit: z.string(), files: filesSchema.nullable() }),
  kept: z.array(keptChangeSchema),
  /** The made-up answers the shared pictures were drawn from, as JSON (`panelSamplesSchema`). */
  samples: z.string().optional(),
  reading: readingSchema.optional(),
  /** When GitHub was last asked, and how that failed. */
  asked: z.object({ at: z.number(), failed: z.enum(COPY_READ_FAILURES).optional() }).optional(),
});
export type LinkFacts = z.infer<typeof factsSchema>;

export type SharedCopyLink = LinkFacts & {
  listing: string;
  kind: ShareItem["kind"];
  /** Null for a listing the person said is none of their items. */
  item: string | null;
};

type Row = { listing_id: string; item_kind: string; item_id: string | null; facts: string };

export class SharedCopyStore {
  constructor(
    private readonly db: AppDatabase,
    /** Hears each link written, inside its transaction. */
    private readonly written: () => void = () => {},
  ) {}

  list(): SharedCopyLink[] {
    // i18n-exempt: SQL, never shown
    const rows = prepared(this.db, "SELECT * FROM shared_copies ORDER BY listing_id").all();
    return (rows as Row[]).flatMap((row) => {
      const link = linkOf(row);
      return link ? [link] : [];
    });
  }

  get(listing: string): SharedCopyLink | undefined {
    // i18n-exempt: SQL, never shown
    const row = prepared(this.db, "SELECT * FROM shared_copies WHERE listing_id = ?").get(listing);
    return row ? linkOf(row as Row) : undefined;
  }

  /** Writes one listing's link; an item belongs to one listing, so its older link goes. */
  put({ listing, kind, item, ...facts }: SharedCopyLink): void {
    this.db.transaction(() => {
      if (item !== null)
        prepared(
          this.db,
          // i18n-exempt: SQL, never shown
          "DELETE FROM shared_copies WHERE item_kind = ? AND item_id = ? AND listing_id <> ?",
        ).run(kind, item, listing);
      prepared(
        this.db,
        // i18n-exempt: SQL, never shown
        `INSERT INTO shared_copies (listing_id, item_kind, item_id, facts) VALUES (?, ?, ?, ?)
         ON CONFLICT (listing_id) DO UPDATE SET
           item_kind = excluded.item_kind, item_id = excluded.item_id, facts = excluded.facts`,
      ).run(listing, kind, item, JSON.stringify(factsSchema.parse(facts)));
    })();
    this.written();
  }

  /**
   * Changes a link still there from its newest facts, since a read of GitHub
   * takes seconds and a share or a choice may land meanwhile.
   */
  change(listing: string, next: (link: SharedCopyLink) => SharedCopyLink | undefined): void {
    this.db.transaction(() => {
      const link = this.get(listing);
      const changed = link && next(link);
      if (changed) this.put(changed);
    })();
  }
}

function linkOf(row: Row): SharedCopyLink | undefined {
  try {
    return {
      listing: row.listing_id,
      kind: shareItemSchema.shape.kind.parse(row.item_kind),
      item: row.item_id,
      ...factsSchema.parse(JSON.parse(row.facts)),
    };
  } catch (error) {
    console.warn(`[listings] the link of ${row.listing_id} could not be read:`, error);
    return undefined;
  }
}
