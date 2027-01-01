import { z } from "zod";
import { mineItemSchema, shareItemSchema } from "./listingShare";

/**
 * How a panel or runbook of the person's own stands beside the copy they
 * shared (docs/listing-share.md, "Linked copies"), as Settings, Community
 * shows it: which copy changed since the last share, and in what words. It
 * names files and never carries what is in them.
 */

/** Which copy changed since both were last level; `unread` while one of them could not be read. */
export const COPY_STANDS = ["in-step", "yours", "theirs", "both", "unread"] as const;
export type CopyStands = (typeof COPY_STANDS)[number];

/** Files and changes one side names before it only counts the rest. */
export const COPY_FILES_SHOWN = 12;
export const COPY_CHANGES_SHOWN = 12;

export const copyChangeSchema = z.object({
  /** What changed: a task's report for the person's own copy, a commit's message for the shared one. */
  words: z.string(),
  at: z.number(),
  /** Who made the commit on GitHub. */
  by: z.string().optional(),
  /** The commit on GitHub. */
  url: z.string().optional(),
  /** The task that made the change here. */
  task: z.object({ id: z.string(), key: z.string(), title: z.string() }).optional(),
});
export type CopyChange = z.infer<typeof copyChangeSchema>;

const copySideSchema = z.object({
  files: z.array(z.string()),
  moreFiles: z.number(),
  /** Newest first; empty when nothing kept says what changed. */
  changes: z.array(copyChangeSchema),
  moreChanges: z.number(),
});
export type CopySide = z.infer<typeof copySideSchema>;

/** Why the newest read of the shared copy failed: nobody signed in, no repository there any more, or no usable answer. */
export const COPY_READ_FAILURES = ["signed-out", "gone", "unreachable"] as const;
export type CopyReadFailure = (typeof COPY_READ_FAILURES)[number];

export const sharedCopySchema = z.object({
  stands: z.enum(COPY_STANDS),
  /** Present when the person's own copy changed; `seen` names the state a Keep to myself answers. */
  yours: copySideSchema.extend({ seen: z.string() }).optional(),
  /** Present when the shared copy changed. */
  theirs: copySideSchema.optional(),
  /** When the shared copy was last read; absent before the first answer. */
  readAt: z.number().optional(),
  failed: z.enum(COPY_READ_FAILURES).optional(),
  /** Changes other people proposed on GitHub that still wait. */
  proposed: z.object({ count: z.number(), url: z.string() }).optional(),
  /** The person said which item the listing belongs to, so they may say otherwise. */
  chosen: z.literal(true).optional(),
});
export type SharedCopy = z.infer<typeof sharedCopySchema>;

export const linkedItemSchema = mineItemSchema.extend({ copy: sharedCopySchema.optional() });
export type LinkedItem = z.infer<typeof linkedItemSchema>;

/** A listing of the person's that no item of theirs is linked to. */
export const unmatchedListingSchema = z.object({
  listing: z.string(),
  kind: shareItemSchema.shape.kind,
  name: z.string(),
  version: z.string(),
  /** They said it is none of their items here. */
  none: z.literal(true).optional(),
});
export type UnmatchedListing = z.infer<typeof unmatchedListingSchema>;

export const copiesViewSchema = z.object({
  items: z.array(linkedItemSchema),
  unmatched: z.array(unmatchedListingSchema),
});
export type CopiesView = z.infer<typeof copiesViewSchema>;

export const copyChangeRequestSchema = z.discriminatedUnion("act", [
  /** Keeps the person's own change out of later versions; `seen` is the state its line showed. */
  z.strictObject({ act: z.literal("keep"), item: shareItemSchema, seen: z.string().max(64) }),
  /** Says which item a listing belongs to, or that it is none of them. */
  z.strictObject({
    act: z.literal("match"),
    listing: z.string().max(64),
    item: shareItemSchema.shape.id.nullable(),
  }),
]);
export type CopyChangeRequest = z.infer<typeof copyChangeRequestSchema>;

export const copyChangeAnswerSchema = z.discriminatedUnion("done", [
  z.object({ done: z.literal(true) }),
  z.object({ done: z.literal(false), why: z.enum(["changed", "unavailable"]) }),
]);
export type CopyChangeAnswer = z.infer<typeof copyChangeAnswerSchema>;
