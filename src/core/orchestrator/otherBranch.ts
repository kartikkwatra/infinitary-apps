import { overridePasses, softHoldWords } from "@shared/holds";
import { type SaidPart, saidPart } from "@shared/i18n/said";
import { openedByTask } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";

/** Where one of a task's own pull requests goes, as its caller read it. */
export type OwnRequest = {
  branch: string;
  number?: number | undefined;
  /** Absent where the host keeps no base for a change. */
  base?: string | null | undefined;
  /** The version, which an override given for one version is read at. */
  head?: string | undefined;
};

/**
 * The branch a task was given (`shape.into`) when a request of its own goes
 * somewhere else, or undefined (docs/forge.md, "A task's own branch"). A
 * request onto the task's own branch still reaches the given one, through
 * the task's change. The captain's override passes it.
 */
export function goesElsewhere(
  record: TaskRecord | undefined,
  request: OwnRequest,
): { base: string; into: string } | undefined {
  const into = record?.shape?.into?.trim();
  const base = request.base?.trim();
  if (!into || !base || base === into || base === record?.branch) return undefined;
  if (overridePasses(record?.delivery, "other-branch", request.head)) return undefined;
  return { base, into };
}

/** Whether a request in the task's project is its own work: on its branch, or opened by it. */
export function isOwnRequest(
  record: TaskRecord,
  request: Pick<OwnRequest, "branch" | "number">,
): boolean {
  return (
    request.branch === record.branch ||
    (request.number !== undefined && openedByTask(record, request.number))
  );
}

/** What the crewmate reads when it would open or offer such a request. */
export function openElsewhereWords(
  { base, into }: { base: string; into: string },
  open?: string,
): string {
  return open
    ? // i18n-exempt: a tool refusal served to the crewmate
      `${open} goes into ${base}, but this task's work goes into ${into}, the branch set for it. Move ${open} onto ${into} where the project lives, or close it and open one with no base named, which goes there. ${softHoldWords("other-branch", "crewmate")}`
    : // i18n-exempt: a tool refusal served to the crewmate
      `Nothing was opened: base ${base} is not where this task's work goes. That is ${into}, the branch set for it: leave base out, or name ${into}. ${softHoldWords("other-branch", "crewmate")}`;
}

/** The merge refused for the same reason, for the first mate and, in `said`, the captain. */
export function mergeElsewhereWords(
  { base, into }: { base: string; into: string },
  label: string,
): { text: string; said: SaidPart } {
  return {
    // i18n-exempt: served to the agents in the merge answer
    text: `Cannot merge: ${label} goes into ${base}, but this task's work goes into ${into}, the branch set for it. Nothing merged. Its crewmate moves ${label} onto ${into} where the project lives. ${softHoldWords("other-branch", "firstmate")}`,
    said: saidPart("settleHoldOtherBase", { base, into }),
  };
}
