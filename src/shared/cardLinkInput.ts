import { z } from "zod";
import { SHARED_NAME_MAX, SHARED_NOTE_MAX } from "./share/noteLimits";

/**
 * Votes and notes people left on a card shared as a link, as the author's windows read them (docs/card-links.md,
 * "What came in from the link"). Every word here was typed by a stranger: a window draws it as text, and nothing an
 * agent reads takes it (`src/core/cardLinks/cardLinkInput.ts`). A name is whatever the person typed, never checked.
 */

const words = (max: number) => z.string().max(max);

/** Who voted or wrote: their number on the link, and the name they typed on a note, if any. */
export const linkVoterSchema = z.strictObject({
  /** Unique across the card's links: a link's guest number alone repeats when a card is shared again. */
  key: z.string().min(1).max(96),
  guest: z.number().int().nonnegative(),
  name: words(SHARED_NAME_MAX).optional(),
});
export type LinkVoter = z.infer<typeof linkVoterSchema>;

const countedSchema = z.strictObject({
  count: z.number().int().nonnegative(),
  voters: z.array(linkVoterSchema).max(200),
});

/** One option of one of the card's questions, as the card shows it now. */
export const linkOptionSchema = countedSchema.extend({
  value: words(200),
  label: words(200),
});

export const linkQuestionSchema = z.strictObject({
  name: words(200),
  many: z.boolean(),
  options: z.array(linkOptionSchema).max(64),
});
export type LinkQuestion = z.infer<typeof linkQuestionSchema>;

/** One of the card's buttons, which the page offers as "What would you do?". */
export const linkButtonSchema = countedSchema.extend({
  id: words(64),
  label: words(120),
});

/** Votes on an option or a button the card no longer shows, kept under "On an earlier version". */
export const linkEarlierVoteSchema = countedSchema.extend({
  label: words(200),
});

/** Where a note points: the words it was written on, as the card showed them, or a part or a place in a picture. */
export const linkNotePlaceSchema = z.strictObject({
  excerpt: words(240).optional(),
  kind: words(32).optional(),
  picture: z.boolean().optional(),
});

const linkNoteFields = {
  id: z.string().min(1).max(64),
  voter: linkVoterSchema,
  text: words(SHARED_NOTE_MAX),
  place: linkNotePlaceSchema.optional(),
  /** When the service took it, in milliseconds since 1970. */
  at: z.number().nonnegative(),
  /** The link is still open, so Remove deletes it on the page too. */
  live: z.boolean(),
};

export const linkNoteSchema = z.strictObject({
  ...linkNoteFields,
  replies: z.array(z.strictObject(linkNoteFields)).max(500),
});
export type LinkNote = z.infer<typeof linkNoteSchema>;

/** Everything that came in from a card's links, as the From the link view and the card's counts draw it. */
export const cardLinkInputSchema = z.strictObject({
  cardId: z.string().min(1).max(128),
  votes: z.number().int().nonnegative(),
  notes: z.number().int().nonnegative(),
  questions: z.array(linkQuestionSchema).max(200),
  buttons: z.array(linkButtonSchema).max(200),
  earlierVotes: z.array(linkEarlierVoteSchema).max(400),
  now: z.array(linkNoteSchema).max(500),
  earlier: z.array(linkNoteSchema).max(500),
});
export type CardLinkInput = z.infer<typeof cardLinkInputSchema>;

/** Which cards have input and how much, pushed whole as `inf:card-link-input` after each change. */
export const cardLinkInputCountsSchema = z.strictObject({
  cards: z
    .array(
      z.strictObject({
        cardId: z.string().min(1).max(128),
        votes: z.number().int().nonnegative(),
        notes: z.number().int().nonnegative(),
        /** Grows with every change to the card's input, so a window reads it again. */
        revision: z.number().int().nonnegative(),
      }),
    )
    .max(10_000),
});
export type CardLinkInputCounts = z.infer<typeof cardLinkInputCountsSchema>;

export const cardLinkNoteRemovedSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), refusal: z.enum(["unreachable", "unavailable"]) }),
]);
export type CardLinkNoteRemoved = z.infer<typeof cardLinkNoteRemovedSchema>;
