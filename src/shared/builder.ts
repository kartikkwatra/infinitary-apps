import type { RepoDelivery } from "./repos";
import { KINDS_BY_DELIVERABLE, type WorkKind } from "./routingPolicy";

/** What a task's record says of it, as far as this rule reads it. */
export type BuilderTask = {
  kind: WorkKind | undefined;
  /** Where it works, "none" where its record names no project. */
  place: "project" | "personal" | "none";
  /** Its change's delivery, "none" where it has no change to deliver (`effectiveTaskPolicies`). */
  delivery: RepoDelivery | "none";
  sideEffect: boolean;
  reader: boolean;
};

/**
 * Whether a task's crewmate is a builder (docs/orchestrator-contract.md, "What a builder is
 * served"): it implements, fixes or does a chore on a project and ends with a change. Planning,
 * answers, research, reviews, personal workspace work, work with no project, tasks that act
 * outside the project and unsafe data readers are served the full instructions, since no trial of the short text covered
 * them; so is a kind the record does not know.
 */
export function isBuilder(task: BuilderTask): boolean {
  return (
    (KINDS_BY_DELIVERABLE.change as readonly string[]).includes(task.kind ?? "") &&
    task.place === "project" &&
    task.delivery !== "none" &&
    !task.sideEffect &&
    !task.reader
  );
}
