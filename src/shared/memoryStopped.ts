import { z } from "zod";

/**
 * One program of the crew's that a Mac's hard memory limit stopped
 * (docs/run.md, "The hard memory limit"), as its guard keeps it and a
 * computer that runs work tells it to its home.
 */
export const memoryStoppedSchema = z.strictObject({
  id: z.string().min(1).max(64),
  /** When it was stopped, by the clock on the wall. */
  at: z.number().int().nonnegative(),
  /** The task whose program it was, or the first mate's own conversation. */
  owner: z.string().min(1).max(200),
  heldBytes: z.number().int().nonnegative(),
  /** What the run declared; absent for a command outside the line. */
  run: z
    .strictObject({ id: z.string().min(1).max(200), declaredBytes: z.number().int().nonnegative() })
    .optional(),
  /** The programs of one name that held the most of it. */
  most: z.strictObject({ name: z.string().max(64), count: z.number().int().positive() }),
});
export type MemoryStopped = z.infer<typeof memoryStoppedSchema>;
