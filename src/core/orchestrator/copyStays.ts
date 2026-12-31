import { type Said, said } from "@shared/i18n/said";
import type { StayingCopy } from "../computers/copyClose";
import { mountsSaid } from "../folderMounts";
import { FIRSTMATE_RECIPIENT, type InboxStore } from "../storage/inboxStore";
import type { TaskService } from "../tasks/taskService";

/**
 * A closed task's working copy stays, though its close already answered:
 * its record says so and the first mate is told, in one write, so neither
 * is ever there without the other. Each start, and each contact with the
 * computer holding it, tries that copy again, so the same reason is told
 * once for the task. `feed: false` keeps the record's line off the feed,
 * where a line that names the copy already goes. Answers whether it was told
 * now; a copy that went, or whose task was purged meanwhile, is nothing to
 * tell.
 */
export function tellCopyStays(
  { tasks, inbox }: { tasks: TaskService; inbox: InboxStore },
  taskId: string,
  copy: StayingCopy,
  { feed = true }: { feed?: boolean } = {},
): boolean {
  return inbox.transaction(() => {
    const record = tasks.get(taskId);
    if (!record || record.workspaceState !== "present") return false;
    const queued = inbox.enqueueWake(
      FIRSTMATE_RECIPIENT,
      {
        facts: {
          kind: "closed-copy-stays",
          task: { id: record.id, key: record.key || record.id, title: record.title },
          ...copy,
        },
        once: `closed-copy-stays:${copy.mounts ?? copy.why}`,
      },
      "agent",
      taskId,
    );
    if (queued === null) return false;
    tasks.note(taskId, lineOf(copy), {
      news: true,
      feed,
      data: { kept: true, reason: copy.reason },
    });
    return true;
  });
}

function lineOf(copy: StayingCopy): Said {
  if (copy.mounts) return said("recordNoteCopyKeptMounts", { why: mountsSaid(copy.mounts) });
  if (copy.why === "in-use") return said("recordNoteHostCopyInUse");
  return copy.why === "unsaved"
    ? said("recordNoteHostCopyKept")
    : said("recordNoteHostCopyNotRemoved");
}
