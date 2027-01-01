import { z } from "zod";

/** An action catalog line's name, as a panel's `actions` grant spells it. */
export const actionNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
