import { said } from "@shared/i18n/said";
import {
  RUNBOOK_SKILLS_UNSTAGED_FIELD,
  runbookSkillsUnstagedOf,
} from "@shared/unstagedRunbookSkills";
import type { CrewCore } from "./crewCore";

/**
 * Names on the task's timeline why its conversation opened without the
 * runbook skills its instructions name, and what clears it, so the person
 * learns a cause no reopening fixes. Each attach writes them again and says
 * it again, so a reason already said is not said again.
 */
export function noteUnstagedRunbookSkills(
  core: Pick<CrewCore, "options">,
  taskId: string,
  reason: string,
): void {
  const { tasks } = core.options;
  if (runbookSkillsUnstagedOf(tasks.timeline(taskId)) === reason) return;
  tasks.note(taskId, said("recordNoteCrewRunbookSkillsUnstaged", { reason }), {
    news: true,
    data: { [RUNBOOK_SKILLS_UNSTAGED_FIELD]: reason },
  });
}
