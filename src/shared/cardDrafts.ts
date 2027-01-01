import { z } from "zod";
import { allowKindSchema } from "./allowMenu";
import { storedBuildSettingsSchema } from "./buildSettings";
import { cardNotesSchema } from "./cardNotes";
import { CARD_MAX_ANSWERS, CARD_REPLY_MAX_CHARS } from "./cards";
import { type FrameAnswer, frameAnswerSchema } from "./plugins/bridge";
import { storedReviewModelPickSchema } from "./reviewModelPick";

/**
 * A shown card's unsent draft, as the first mate's computer keeps it for
 * every window that shows the card (docs/card-authoring.md, "Unsent picks
 * follow you"): the picks in the card's body by question, the words in the
 * card's own field, the notes waiting to go with them, the model picked on
 * its review button, the yes picked on its Allow button and the settings
 * picked for the builds its approval files. A draft lasts as long as its card
 * is open or, ended, still up until they close it, and is never read by an
 * agent; nothing it holds is sent until the captain presses a button or sends
 * a reply.
 */

/** The contract change that adds drafts (`src/shared/contract-changes/card-drafts.md`). */
export const CARD_DRAFTS = "card-drafts";
/** The contract change that keeps an ended card's draft (`ended-card-drafts.md`). */
export const ENDED_CARD_DRAFTS = "ended-card-drafts";
/** The contract change that marks picks brought over from an ended card (`brought-over-picks.md`). */
export const BROUGHT_OVER_PICKS = "brought-over-picks";

const cardIdSchema = z.string().min(1).max(256);
/** The card's opening a draft belongs to (`Card.lifecycleId`): a card reopened under its id starts a new one. */
const lifecycleSchema = z.string().min(1).max(64);

/**
 * One card's draft. `revision` counts the changes the card's draft took,
 * from 1; a card with no draft reads at revision 0 with nothing in it.
 */
export const cardDraftSchema = z.strictObject({
  cardId: cardIdSchema,
  /** The card's opening, absent for a card written before openings were kept. */
  lifecycle: lifecycleSchema.optional(),
  revision: z.number().int().nonnegative(),
  /** The body's answers that a window changed, one per question name. */
  answers: z.array(frameAnswerSchema).max(CARD_MAX_ANSWERS),
  words: z.string().max(CARD_REPLY_MAX_CHARS),
  notes: cardNotesSchema,
  /**
   * The model picked on the card's review button menu, absent while none is
   * (`review-model-menu.md`); sent only to a window whose hello lists that change.
   */
  reviewModel: storedReviewModelPickSchema.optional(),
  /**
   * How many of the picks the captain has not sent, on an ended card only;
   * the app's own picks, those a reply already sent and those a put-off keeps
   * for the card's return do not count. Sent
   * only to a client whose hello lists `ended-card-drafts`.
   */
  unsentPicks: z.number().int().nonnegative().max(CARD_MAX_ANSWERS).optional(),
  /**
   * The questions, by name, that still hold the pick the captain left unsent
   * on an ended card that asked the same, on an open card only and absent when
   * none does; a pick they change leaves the list for good. Sent only to a
   * client whose hello lists `brought-over-picks`.
   */
  broughtOver: z.array(frameAnswerSchema.shape.name).max(CARD_MAX_ANSWERS).optional(),
  /**
   * The kind of yes picked on the card's Allow button menu, absent while the
   * button stands on its start (`allow-menu.md`); sent only to a window whose
   * hello lists that change.
   */
  allow: allowKindSchema.optional(),
  /**
   * The settings picked on the approval's menu for the builds it files,
   * absent while they are the usual ones (`build-menu.md`); sent only to a
   * window whose hello lists that change.
   */
  buildSettings: storedBuildSettingsSchema.optional(),
});
export type CardDraft = z.infer<typeof cardDraftSchema>;

/** Every shown card's draft that holds anything, as a window reads them at each welcome. */
export const cardDraftsSchema = z.array(cardDraftSchema);

/**
 * What a window changed in a card's draft since it last heard the draft at
 * `since`. Each part named takes its new value, unless another window
 * changed that same part after `since`: then the newer value stays.
 */
export const cardDraftChangeSchema = z.strictObject({
  since: z.number().int().nonnegative(),
  /** The card's opening the window changed; a change for an earlier opening is refused as closed. */
  lifecycle: lifecycleSchema.optional(),
  answers: z.array(frameAnswerSchema).max(CARD_MAX_ANSWERS).optional(),
  words: z.string().max(CARD_REPLY_MAX_CHARS).optional(),
  notes: cardNotesSchema.optional(),
  /** The review button's pick, null when it went back to Auto. */
  reviewModel: storedReviewModelPickSchema.nullable().optional(),
  /** The Allow button's pick, null when it went back to its start. */
  allow: allowKindSchema.nullable().optional(),
  /** The approval's picks, whole, null when they went back to the usual settings. */
  buildSettings: storedBuildSettingsSchema.nullable().optional(),
});
export type CardDraftChange = z.infer<typeof cardDraftChangeSchema>;

/**
 * The parts of a change that another window's newer change kept the draft
 * from taking, named as the change named them: the questions by name, and
 * the words, the notes, the review button's pick, the Allow button's or the
 * approval's.
 */
export const cardDraftPassedSchema = z.strictObject({
  answers: z.array(frameAnswerSchema.shape.name).max(CARD_MAX_ANSWERS).optional(),
  words: z.literal(true).optional(),
  notes: z.literal(true).optional(),
  reviewModel: z.literal(true).optional(),
  allow: z.literal(true).optional(),
  buildSettings: z.literal(true).optional(),
});
export type CardDraftPassed = z.infer<typeof cardDraftPassedSchema>;

/**
 * The change's answer: the card's draft as it now stands, with the parts a
 * newer change kept it from taking (`passed`), or why nothing was kept - the
 * card is no longer shown or opened anew, or its answers would pass what a
 * press may send (`CARD_ANSWERS_MAX_BYTES`).
 */
export const cardDraftChangedSchema = z.union([
  z.strictObject({ draft: cardDraftSchema, passed: cardDraftPassedSchema.optional() }),
  z.strictObject({ refused: z.enum(["closed", "too-large"]) }),
]);
export type CardDraftChanged = z.infer<typeof cardDraftChangedSchema>;

export function emptyDraft(cardId: string): CardDraft {
  return { cardId, revision: 0, answers: [], words: "", notes: [] };
}

/** What clearing the picks brought over writes: each of those questions back to no pick, any other left as it is. */
export function broughtOverCleared(broughtOver: readonly string[]): FrameAnswer[] {
  return broughtOver.map((name) => ({ name, values: [], changed: false }));
}

/** Whether an ended card's draft holds anything the captain has not sent, which its Send my answers sends. */
export function draftUnsent(draft: Pick<CardDraft, "unsentPicks" | "words" | "notes">): boolean {
  if (draft.unsentPicks === undefined) return false;
  return draft.unsentPicks > 0 || draft.words.trim().length > 0 || draft.notes.length > 0;
}
