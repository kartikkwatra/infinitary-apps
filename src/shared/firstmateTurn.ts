import { z } from "zod";

/**
 * The first mate's turn as a window can interrupt it
 * (docs/firstmate-runaway-hardening.md, "The person's stop"). The first
 * mate's computer decides all of it, so windows whose clocks differ show the
 * same.
 */
export const firstmateTurnSchema = z.object({
  /** What an interrupt names, so a late press ends no later turn. */
  id: z.string().min(1).max(128),
  /** The Interrupt control stands in the message box; its key and command run before that too. */
  offered: z.boolean(),
  /** Whole minutes without a word, once the quiet line shows. */
  quietMinutes: z.number().int().positive().optional(),
  /** The person interrupted it and it has not ended yet. */
  stopping: z.literal(true).optional(),
});
export type FirstmateTurnView = z.infer<typeof firstmateTurnSchema>;

export const interruptFirstmateRequestSchema = z.object({ turnId: z.string().min(1).max(128) });
/** `over`: the turn had already ended, and nothing changed. */
export const interruptFirstmateResultSchema = z.object({
  outcome: z.enum(["interrupted", "over"]),
});
export type InterruptFirstmateResult = z.infer<typeof interruptFirstmateResultSchema>;

export const tryAgainRequestSchema = z.object({ askId: z.string().min(1).max(128) });
/** `gone`: no interrupted message with that id waits, as after another window's press. */
export const tryAgainResultSchema = z.object({ outcome: z.enum(["trying", "gone"]) });
export type TryAgainResult = z.infer<typeof tryAgainResultSchema>;
