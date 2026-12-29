import { checksThatRan } from "@shared/checkSnapshot";
import type { ForgeCheck, ForgeChecks } from "../forge";

/**
 * How long after the app pushed a batch's version, or the host confirmed its pull request,
 * a reading where no check ran may count as no checks in a project recorded as running none
 * (docs/forge.md, "A project with no checks"). GitHub registers a pull request's workflow
 * runs within seconds of it opening, and an empty list looks the same whether runs are
 * still coming or none will, so the minute is the only way to tell them apart.
 */
export const BATCH_EMPTY_READING_MIN_MS = 60_000;

/** How long a batch version waits with no check started before the first mate hears it once. */
export const BATCH_NO_CHECKS_WAKE_MS = 2 * 60 * 60_000;

export type BatchNoChecksFacts = {
  /** Whether the project's host runs checks at all (`Forge.hasChecks`). */
  hostHasChecks: boolean;
  /** Whether the project is recorded as running no pull request checks (`RepoView.noChecks`). */
  projectRecord: boolean;
  /** When the app last pushed this version or the host confirmed its pull request, whichever is later. */
  pushed: number;
  now: number;
};

/**
 * Whether a batch's reading where no check ran - none at all, or only skipped ones - counts
 * as passed. A batch pull request runs the project's pull request checks, which no member's
 * pushed branch ran, so a member's declaration for its own branch is no input here: only a
 * host with no checks, or the project's record that its pull requests run none, held for a
 * minute after the push so runs that are on their way register first.
 */
export function batchRunsNoChecks(facts: BatchNoChecksFacts): boolean {
  if (!facts.hostHasChecks) return true;
  return facts.projectRecord && facts.now - facts.pushed >= BATCH_EMPTY_READING_MIN_MS;
}

/** A complete reading where no check ran: none at all, or only skipped ones. */
export function noneStartedOn(
  checks: Pick<ForgeChecks, "items" | "complete" | "problem">,
): boolean {
  return checks.complete !== false && !checks.problem && checksThatRan(checks.items).length === 0;
}

/**
 * The checks of a held batch's reading that never ran to an end on its
 * changes, each name once: cancelled, skipped or not finished yet, a manual
 * job nobody started, and a job its project allows to fail that was
 * cancelled. A row that sums up a whole run (`ForgeCheck.summary`) names no
 * check: its jobs are the checks. Undefined when the reading is incomplete,
 * so which checks never ran is not known.
 */
export function notRun(checks: ForgeChecks): string[] | undefined {
  if (checks.complete === false || checks.problem || checks.notStarted) return undefined;
  const unfinished = (item: ForgeCheck) =>
    item.summary !== true &&
    (item.state === "cancelled" ||
      item.state === "skipped" ||
      item.state === "pending" ||
      (item.state === "neutral" &&
        (item.manual === true ||
          (item.failureAllowed === true && /^cancell?ed$/.test(item.status ?? "")))));
  return [...new Set(checks.items.filter(unfinished).map((item) => item.name))];
}
