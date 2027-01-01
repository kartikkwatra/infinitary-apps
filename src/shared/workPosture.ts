import { z } from "zod";
import { CUT_OFF_CLASSES } from "./authFailure";
import { accountBudgetSchema } from "./budget";
import { gatewayRefusalSchema } from "./claudeAccess";

/**
 * What holds the task's account behind a paused-for-access posture: a typed
 * cut-off (docs/quota.md, "Typed cut-offs"), a pause or a used-up allowance
 * ("An account that takes no turn" there). It carries its class, the provider
 * as the captain names it, and the reset a spent allowance carries. A card
 * thread's waiting line names the way back from it (docs/card-threads.md,
 * "The waiting line").
 */
export const accountHoldSchema = z.object({
  class: z.enum(CUT_OFF_CLASSES),
  /** The person paused the account; sent with the class `refused`, which is all an older side reads. */
  paused: z.literal(true).optional(),
  provider: z.string(),
  resetsAt: z.number().optional(),
  /** The person's own spending budget is what is spent; an older side reads a used-up allowance. */
  budget: accountBudgetSchema.optional(),
  /** The model held for usage credits while the plan has room (`docs/quota.md`, "A hold on one model"). */
  model: z.string().min(1).optional(),
  /** The spent allowance is a limit set at the provider (`docs/quota.md`, "A limit set at OpenRouter"). */
  spendingLimit: z.literal(true).optional(),
  /**
   * Where the account is, for a task on a computer that runs work, which
   * runs on that computer's own sign-in ("on Mac mini", "as Builder");
   * absent for this Mac's own.
   */
  where: z.string().optional(),
  /** The address the refusal came back from (`gateway-refusal.md`). */
  gateway: gatewayRefusalSchema.optional(),
});
export type AccountHold = z.infer<typeof accountHoldSchema>;

/** Presentation only: never a session state or a recovery witness. */
export const workPostureSchema = z.object({
  state: z.enum(["active", "idle", "paused", "unknown"]),
  reason: z.enum([
    "turn",
    "job",
    "checks",
    "guidance",
    "settlement",
    "timed-wait",
    "captain",
    "inactive",
    "access",
    "dependency",
    "unobserved",
  ]),
  /**
   * Present on `access` while the task's account holds its work: a typed cut-off stands on it, or
   * it is paused or used up (docs/quota.md, "An account that takes no turn").
   */
  hold: accountHoldSchema.optional(),
  /**
   * A crewmate failing at its provider (docs/inbox.md): `retrying` on the
   * guidance posture while the app retries on its own, `stuck` once the same
   * refusal stopped the retry. Older views ignore it and keep the reason's words.
   */
  atProvider: z.enum(["retrying", "stuck"]).optional(),
  /**
   * Beside the inactive posture: its lane is held because the app, or the
   * computer that runs work it ran on, stopped unexpectedly twice in a row
   * during its turn (docs/inbox.md, "A turn the app stops under twice").
   * Older views ignore it and read no continuing work.
   */
  crashHeld: z.literal(true).optional(),
  /**
   * A plan's critique runs while its card waits off the stack for it
   * (docs/delivery-rigor.md, "Critiquing a plan"), with the model it runs
   * on once known. Beside the job posture, so older views read background work.
   */
  critique: z.object({ model: z.string().min(1).optional() }).optional(),
  /**
   * Another model advises on its reviewer's findings while their card waits
   * off the stack (docs/delivery-rigor.md, "Advising on review findings"),
   * on the same terms as `critique`.
   */
  advice: z.object({ model: z.string().min(1).optional() }).optional(),
  /** Pending batch status on the offered version; older views keep their checks look. */
  batch: z.enum(["waiting", "in-batch", "paused"]).optional(),
  /**
   * The watched contribution is open with its upstream maintainers: `active`
   * while a check still runs on its version, `idle` once only they can move it.
   */
  maintainers: z.boolean().optional(),
  /**
   * What a card of it the captain put off waits for, when nothing nearer
   * moves it (`PutOffUntil`'s kind): `date`, `event` or the captain's `word`.
   * A put-off until another task's close reads as that task's wait instead.
   */
  putOff: z.enum(["date", "event", "word"]).optional(),
  /**
   * Who outside the captain and crew holds its next move, in their own words:
   * an event put-off's integration, or the owner its crewmate declared outside.
   */
  outside: z.string().optional(),
  /**
   * A kept merge waits for a review the host requires (docs/forge.md, "A
   * review the host requires"): `required` an approval, `changes` a changes
   * request; `who` names the reviewers, absent when the host names no one.
   * `outside` names them too, or the host, for views that read only it.
   */
  review: z
    .object({ state: z.enum(["required", "changes"]), who: z.string().min(1).optional() })
    .optional(),
});
export type WorkPosture = z.infer<typeof workPostureSchema>;
