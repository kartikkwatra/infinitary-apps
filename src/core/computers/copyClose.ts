import type { UnremovedMounts } from "@shared/folderMounts";
import { said } from "@shared/i18n/said";
import type { TaskService } from "../tasks/taskService";
import { type KeptWork, keptWorkSaid } from "../workspace/workspaceService";
import type { CopyRetirement } from "./copies";

/** What a closed task's copy retirement keeps in step on the task record. */
export type CopyCloseRecord = Pick<TaskService, "get" | "note"> & {
  placement: Pick<TaskService["placement"], "markWorkspaceRemoved" | "releasePlacement">;
};

/**
 * Why a closed task's working copy is still there: its work could not be
 * saved, so nothing was deleted, a program is using it, so nothing was
 * deleted either and its work is saved, its work is saved and the copy
 * itself could not be removed, or something is, or may be, mounted in it.
 */
export type StayingCopy = {
  why: "unsaved" | "in-use" | "not-removed" | "mounts";
  reason: string;
  /** With `mounts`, whether the computer's mounts were read. */
  mounts?: UnremovedMounts;
  /** The computer that runs work holding it, as Devices names it; absent for the home's own. */
  computer?: string;
  /** The copy's folder, on the home. */
  folder?: string;
};

export type ClosedCopy =
  | { outcome: "removed" }
  /** It stays as it was, and `reason` says why; the record still names it. */
  | { outcome: "kept"; reason: string; mounts?: UnremovedMounts; inUse?: true }
  /** The record no longer names a copy: another close removed it meanwhile. */
  | { outcome: "none" };

/**
 * A closed task's working copy goes by the one rule (`retireCopy`, through
 * `retire`) wherever it is, and the task record follows the same way on
 * every computer: removed, with a quiet note naming what was saved first, or
 * kept, which `stays` tells (`tellCopyStays`). `discard`, the person's own
 * discard, removes a copy the rule kept, and is refused by one something is
 * mounted in. `there` names the computer that runs work holding it, which the
 * note names and whose placement ends with its copy.
 */
export async function retireClosedCopy(
  tasks: CopyCloseRecord,
  taskId: string,
  retire: () => Promise<CopyRetirement>,
  options: {
    discard?: () => Promise<void>;
    stays?: (copy: StayingCopy) => void;
    there?: { deviceId: string; name: string };
  } = {},
): Promise<ClosedCopy> {
  const retired = await retire();
  if (retired.outcome !== "removed") {
    const reason =
      retired.outcome === "kept"
        ? retired.reason
        : // i18n-exempt: a reason kept in the note's data and the log, never drawn
          "its work has nowhere at the home to be kept";
    if (options.discard) {
      await options.discard();
      releaseThere(tasks, taskId, options.there);
      tasks.placement.markWorkspaceRemoved(taskId);
      return { outcome: "removed" };
    }
    // Git was awaited: a concurrent close may have removed it meanwhile.
    if (tasks.get(taskId)?.workspaceState !== "present") return { outcome: "none" };
    const mounts = retired.outcome === "kept" ? retired.mounts : undefined;
    const inUse = retired.outcome === "kept" && retired.inUse;
    options.stays?.({
      ...(mounts ? { why: "mounts", mounts } : { why: inUse ? "in-use" : "unsaved" }),
      reason,
      ...(options.there ? { computer: options.there.name } : {}),
    });
    return {
      outcome: "kept",
      reason,
      ...(mounts ? { mounts } : {}),
      ...(inUse ? { inUse } : {}),
    };
  }
  releaseThere(tasks, taskId, options.there);
  const record = tasks.get(taskId);
  if (record?.workspaceState === "present") tasks.placement.markWorkspaceRemoved(taskId);
  if (retired.kept) noteSaved(tasks, taskId, retired.kept, options.there);
  return { outcome: "removed" };
}

/** A copy there that goes ends the task's placement on that computer with it. */
function releaseThere(
  tasks: CopyCloseRecord,
  taskId: string,
  there: { deviceId: string; name: string } | undefined,
): void {
  const placement = tasks.get(taskId)?.placement;
  if (there && placement)
    tasks.placement.releasePlacement(taskId, placement.snapshot.orderId, "ended");
}

function noteSaved(
  tasks: CopyCloseRecord,
  taskId: string,
  kept: KeptWork,
  there: { deviceId: string; name: string } | undefined,
): void {
  const saved = keptWorkSaid(kept);
  tasks.note(
    taskId,
    there
      ? said("recordNoteHostCopyRemovedThere", { computer: there.name, saved })
      : said("recordNoteHostCopyRemoved", { saved }),
    { news: false, data: { saved: kept, ...(there ? { device: there.deviceId } : {}) } },
  );
}
