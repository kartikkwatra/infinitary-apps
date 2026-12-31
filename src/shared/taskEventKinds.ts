import { z } from "zod";

/** What a task's timeline event says happened; `./tasks` re-exports it beside the schemas that carry one. */
export const taskEventKindSchema = z.enum([
  "created",
  "ask",
  "answered",
  "briefed",
  "dispatched",
  "steered",
  "progress",
  "report",
  "failed",
  "card_raised",
  "card_resolved",
  "status",
  "linked",
  "unlinked",
  "moved",
  "pr_opened",
  "ci",
  "landed",
  "merged",
  "triaged",
  "note",
  "compacted",
  "interrupted",
  "decided",
  "escalated",
  "review",
  "cap_reset",
  "replied",
]);
export type TaskEventKind = z.infer<typeof taskEventKindSchema>;
