import {
  type AlreadyAllowed,
  alreadyAllowedOpening,
  alreadyAllowedWords,
  NOTHING_ALREADY_ALLOWED,
} from "@shared/captainAllowances";
import type { EffectiveTaskPolicies } from "@shared/taskPolicies";
import { appTool } from "../axi/appToolWords";
import { startDirectionCrewWords } from "../prompts/startDirection";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { alreadyAllowed } from "../tasks/alreadyAllowed";
import type { TaskService } from "../tasks/taskService";
import type { RestartTold } from "./restartTold";

/**
 * What the captain allows on a task and its policies, read when a turn of a
 * conversation that replaced the task's earlier one is composed (#1523,
 * docs/delivery-rigor.md, "What the captain already allowed"). The brief that
 * conversation is served again is the one its first turn read, so a yes given
 * since, a yes taken back since and a policy changed since reach it only here.
 * Never saved: the restart's row carries it only in the turn that serves it.
 */
export type RestartStanding = { allowed: AlreadyAllowed; policies?: EffectiveTaskPolicies };

type StandingTasks = Parameters<typeof alreadyAllowed>[0] & Pick<TaskService, "policiesOf">;

/**
 * The task's standing now, or undefined for a review, whose current
 * assignment carries its builder's list (`refreshReview`).
 */
export function restartStanding(
  tasks: StandingTasks,
  record: TaskRecord | undefined,
): RestartStanding | undefined {
  if (!record || record.shape?.kind === "review") return undefined;
  const policies = tasks.policiesOf(record);
  return { allowed: alreadyAllowed(tasks, record), ...(policies ? { policies } : {}) };
}

/**
 * `rows` with `now` and `told` on each restart's row, as the turn composed now
 * renders them; the copies are never written back.
 */
export function rowsWithStanding<Row extends Pick<InboxRow, "facts">>(
  rows: readonly Row[],
  now: RestartStanding | undefined,
  told?: RestartTold,
): Row[] {
  return rows.map((row) =>
    (now || told) && row.facts?.kind === "conversation-restart"
      ? { ...row, facts: { ...row.facts, ...(now ? { now } : {}), ...(told ? { told } : {}) } }
      : row,
  );
}

/**
 * The words a restarted conversation reads after its brief: the current list,
 * or that nothing stands now when the brief it re-read carried a list, then
 * the current policies, under one sentence saying they replace the brief's.
 * Empty when there is nothing to say.
 */
export function restartStandingWords(standing: RestartStanding, brief: string | undefined): string {
  const listed = alreadyAllowedWords(standing.allowed, "crewmate", appTool("github_write"));
  // The brief's list opens with the same bytes the list renderer writes, so a
  // brief that carried one is told the list is now empty rather than left standing.
  const allowed =
    listed || (brief?.includes(alreadyAllowedOpening("crewmate")) ? NOTHING_ALREADY_ALLOWED : "");
  // i18n-exempt: served to the crewmate, never shown to a person
  const policies = standing.policies
    ? `Current task policies: ${JSON.stringify(standing.policies)}. Read current policies before pushing or merging; later policy notices supersede these, not the scope.${standing.policies.autonomy.value && standing.policies.autonomy.direction ? ` ${startDirectionCrewWords(standing.policies.autonomy.direction)}` : ""}`
    : "";
  if (!allowed && !policies) return "";
  // i18n-exempt: served to the crewmate, never shown to a person
  const lead = `What the captain already allowed and your task's policies, as they stand now: they replace any Already allowed list or task policies ${brief ? "in the brief above" : "you read before"}.`;
  return [lead, allowed, policies].filter(Boolean).join("\n\n");
}

/**
 * The list a fold line serves after it: for a fold the host heard, the list
 * now, since the summary may have dropped the one served or kept one since
 * changed; none for the line that a fold only may have happened, which rides
 * every turn on a computer that cannot report folds, nor for a review.
 */
export function foldStandingWords(
  told: "folded" | "maybe",
  standing: RestartStanding | undefined,
): string | undefined {
  if (told !== "folded" || !standing) return undefined;
  return (
    alreadyAllowedWords(standing.allowed, "crewmate", appTool("github_write")) ||
    NOTHING_ALREADY_ALLOWED
  );
}
