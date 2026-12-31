import { isHostAssessment } from "@shared/planCritique";

/**
 * Whether a task is an independent review of the builder it is a part of:
 * its working copy starts at the builder's version it was assigned, never
 * at the main branch (`CrewStarts`, `ReviewReads.refreshReview`).
 */
export function readsBuilder(
  record:
    | { parentId?: string | null; shape?: { kind?: string; kind_source?: string } | null }
    | undefined,
): boolean {
  return record?.shape?.kind === "review" && !isHostAssessment(record.shape) && !!record.parentId;
}
