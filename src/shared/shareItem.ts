import { z } from "zod";

/** What the person can share: a panel or runbook in their own workspace, by its id. */
export const shareItemSchema = z.strictObject({
  kind: z.enum(["panel", "runbook"]),
  id: z.string().min(1).max(64),
});
export type ShareItem = z.infer<typeof shareItemSchema>;
