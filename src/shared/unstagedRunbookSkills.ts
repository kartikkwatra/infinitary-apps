import { z } from "zod";

/**
 * Why a conversation opened without the runbook skills its instructions
 * name: the error its staging folder answered when they were written there,
 * such as a folder another account owns or a full disk.
 */
export const RUNBOOK_SKILLS_UNSTAGED_MAX = 1000;
export const runbookSkillsUnstagedSchema = z.string().min(1).max(RUNBOOK_SKILLS_UNSTAGED_MAX);

/** An error's text cut to what the schema keeps. */
export function unstagedReason(error: unknown): string {
  // i18n-exempt: the error's own text, as Node words it, shown beside translated words.
  const text = String(error).trim() || "Error";
  return text.length > RUNBOOK_SKILLS_UNSTAGED_MAX
    ? `${text.slice(0, RUNBOOK_SKILLS_UNSTAGED_MAX - 1)}…`
    : text;
}

/** The timeline note's data field that holds the reason. */
export const RUNBOOK_SKILLS_UNSTAGED_FIELD = "runbookSkillsUnstaged";

/** The reason the newest such note of a timeline holds, if any. */
export function runbookSkillsUnstagedOf(
  timeline: readonly { data?: Record<string, unknown> | null }[],
): string | undefined {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const parsed = runbookSkillsUnstagedSchema.safeParse(
      timeline[index]?.data?.[RUNBOOK_SKILLS_UNSTAGED_FIELD],
    );
    if (parsed.success) return parsed.data;
  }
  return undefined;
}
