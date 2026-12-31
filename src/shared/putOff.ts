import { z } from "zod";
import { storedBuildSettingsSchema } from "./buildSettings.ts";
import {
  ANYTHING_ELSE_ANSWER,
  CARD_MAX_ANSWERS,
  CARD_REPLY_MAX_CHARS,
  type CardAnswer,
  cardAnswerSchema,
} from "./cardAnswers.ts";
import { cardNotesSchema } from "./cardNotes.ts";
import { storedReviewModelPickSchema } from "./reviewModelPick.ts";

/**
 * When a put-off choice comes back (INF-3846 piece 3, docs/card-authoring.md
 * "Not until"): a task's close, whatever closed it (`task` is its id), a time
 * (`at`, epoch milliseconds), any event something connected tells (as an
 * Automation event rule names it), or the captain's word, which only the
 * captain or the first mate on their words brings back. Each but the word
 * waits through an Automation rule; each is a typed fact the host holds and
 * it reads no words. `backlog` on the word is a plan's Save and defer
 * (docs/card-authoring.md, "The handoff"): the card's own started task goes
 * back to the backlog in the same write, and its start brings the card back.
 */
export const putOffUntilSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("close"), task: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("date"), at: z.number().int().nonnegative() }),
  z.object({
    kind: z.literal("event"),
    integration: z.string().min(1).max(48),
    event: z.string().min(1).max(48),
    filter: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ kind: z.literal("word"), backlog: z.literal(true).optional() }),
]);
export type PutOffUntil = z.infer<typeof putOffUntilSchema>;

/** Whether a put-off saves its card's task to the backlog, where the task's start brings the card back. */
export function savesToBacklog(until: PutOffUntil | undefined): boolean {
  return until?.kind === "word" && until.backlog === true;
}

/**
 * What the captain left on a card when it was put off, given back when it
 * comes back (INF-13176 part put-off-keeps-picks, docs/card-authoring.md
 * "Not until"): the body's picks by question, the words in the card's own
 * field, its queued notes, its review button's model pick and its approval's
 * settings, as its draft held them (`@shared/cardDrafts`), or a Not until
 * click's sent answers and those picks. It lives here rather than beside the draft's own schema
 * because `./cards` reads this module.
 */
export const keptCardDraftSchema = z.strictObject({
  answers: z.array(cardAnswerSchema).max(CARD_MAX_ANSWERS),
  words: z.string().max(CARD_REPLY_MAX_CHARS).optional(),
  notes: cardNotesSchema.optional(),
  reviewModel: storedReviewModelPickSchema.optional(),
  buildSettings: storedBuildSettingsSchema.optional(),
});
export type KeptCardDraft = z.infer<typeof keptCardDraftSchema>;

/**
 * A Not until click's sent answers, as the draft its card comes back with:
 * the body's answers the captain sent with the click. The field's words
 * (`anything_else`) went to the author with the click, and a skipped
 * question sent only the card's own Default, so neither comes back as a
 * pick. The review button's model and the approval's settings ride only
 * their own press, so the click passes them from the card's draft. Undefined
 * when nothing is left.
 */
export function keptDraftOfAnswers(
  answers: readonly CardAnswer[] | undefined,
  menus: Pick<KeptCardDraft, "reviewModel" | "buildSettings"> | undefined,
): KeptCardDraft | undefined {
  const kept = (answers ?? []).filter(
    (answer) => answer.name !== ANYTHING_ELSE_ANSWER && answer.skipped !== true,
  );
  const { reviewModel, buildSettings } = menus ?? {};
  if (kept.length === 0 && !reviewModel && !buildSettings) return undefined;
  return {
    answers: kept,
    ...(reviewModel ? { reviewModel } : {}),
    ...(buildSettings ? { buildSettings } : {}),
  };
}

/**
 * A put-off the host keeps on a closed card's row (`cards.put_off_json`):
 * which choice the captain clicked, when, what brings the same card back,
 * the Automation rule waiting for it (absent for the captain's word) and
 * the task it belongs to.
 * Cleared when the card is raised again or its task closes.
 */
export const keptPutOffSchema = z.object({
  action: z.string().min(1),
  until: putOffUntilSchema,
  at: z.number().int().nonnegative(),
  rule: z.string().min(1).optional(),
  /**
   * The task it belongs to, kept when the captain clicked: the card's own
   * task, else the decision or host-card row the click left open. Absent
   * for a card with neither.
   */
  task: z.string().min(1).optional(),
  /**
   * When a move of the task's own reached it after the click, as a lane row
   * other than a put-off card's own choice or reply, a standing or priority
   * notice or a row carrying on an earlier turn, such as a job's end
   * (`PutOffs.noteRowsOut`, outside report #346). A put-off with it no
   * longer holds the task.
   */
  moved: z.number().int().nonnegative().optional(),
  /** What the captain left on the card, absent when it held nothing (`keptCardDraftSchema`). */
  draft: keptCardDraftSchema.optional(),
  /**
   * How that draft stood on the opening it left: the questions still holding
   * the app's own pick (Recommend defaults), and its last revision. Read only
   * when the ended card takes that draft back, such as when the put-off's task
   * closes; absent after a Not until click, whose answers went.
   */
  stood: z
    .object({ appPicks: z.array(z.string()), revision: z.number().int().nonnegative() })
    .optional(),
});
export type KeptPutOff = z.infer<typeof keptPutOffSchema>;

/** The tasks whose plan the captain saved, each by the put-off that keeps its card. */
export function savedPlanTasks(
  kept: Iterable<{ putOff: Pick<KeptPutOff, "task" | "until"> }>,
): ReadonlySet<string> {
  const tasks = new Set<string>();
  for (const { putOff } of kept)
    if (putOff.task && savesToBacklog(putOff.until)) tasks.add(putOff.task);
  return tasks;
}
