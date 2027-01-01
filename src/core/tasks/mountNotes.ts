import type { UnremovedMounts } from "@shared/folderMounts";
import { said } from "@shared/i18n/said";
import { mountsSaid } from "../folderMounts";
import type { TaskService } from "./taskService";

/**
 * What of a closed or resting task's folder stays because of its mounts, by
 * the key its note's data keeps. A closed task's working copy is told by
 * `tellCopyStays` instead, since the first mate hears of that one too.
 */
const LINES = {
  leftoverMounts: "recordNoteTaskLeftoversMounts",
  cacheMounts: "recordNoteTaskCachesMounts",
} as const;

/**
 * Says on a task's record why something of it stays, once for each reason:
 * every later pass meets it again.
 */
export function noteMounts(
  tasks: Pick<TaskService, "hasNoteWith" | "note">,
  taskId: string,
  what: keyof typeof LINES,
  mounts: UnremovedMounts,
): void {
  if (tasks.hasNoteWith(taskId, what, mounts)) return;
  tasks.note(taskId, said(LINES[what], { why: mountsSaid(mounts) }), {
    news: false,
    data: { [what]: mounts },
  });
}
