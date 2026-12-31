import type { BatchesRepoView } from "./batches.ts";
import {
  type BatchHoldRow,
  type BatchHoldState,
  batchHoldFactsOf,
  batchHoldState,
  type LeftOutNext,
  leftOutNext,
} from "./batchNextStep.ts";

/**
 * How the parts of one project's batches stand, read from its `batches.list` entry (docs/forge.md,
 * "The Batches panel"), for the agents' read of the panel (`tasks` with `batches`). The panel
 * keeps its own copies in its `words.ts` (`stateOf`, `waitCells`, `fixRunOf`, `holdOf`, `nextOf`),
 * since a panel imports only its own files; `batchStanding.bounded.test.ts` holds them equal.
 */

type Open = NonNullable<BatchesRepoView["open"]>;
type LineChange = BatchesRepoView["line"][number];

/** What the open batch is doing now. */
export type OpenBatchState = "held" | "queued" | "combining" | "opening" | "merging" | "checking";

export function openBatchState(open: Open): OpenBatchState {
  if (open.hold) return "held";
  if (open.queued) return "queued";
  if (open.stale) return "combining";
  if (open.number === null) return "opening";
  if (open.merging) return "merging";
  return "checking";
}

/** How a change in line stands for the next batch, and on what. */
export type LineStanding =
  | {
      kind: "fix" | "fits" | "moved" | "trying" | "unchecked";
    }
  /** `ahead` is the key of the change it clashed with or waits on, when known. */
  | { kind: "rebuilding" | "waiting-repair"; ahead: string | null }
  | { kind: "waits-for" | "clashes-change"; key: string }
  | { kind: "clashes-branch"; branch: string }
  | { kind: "refused"; reason: string }
  /** Both on the open batch: `held` is whether its repair or its next combining is waited on. */
  | { kind: "clashes" | "waits-batch"; number: number; held: boolean };

/** When a change in line joins a batch. */
export type LineJoins =
  | { kind: "behind"; key: string }
  | { kind: "after-batch"; number: number }
  | { kind: "at"; at: number }
  /** Once: resumed, the batch forms, the held batch takes it, it is checked, rebuilt or approved again; `none` never as approved. */
  | {
      kind: "paused" | "next" | "held" | "checked" | "rebuilt" | "approved" | "none";
    };

/** Whether a declared fix in line waits for the next batch instead of joining the held one. */
function fixGoesNext(open: BatchesRepoView["open"]): boolean {
  const hold = open?.hold;
  return (
    open?.number != null &&
    (hold?.reason === "rules" || (hold?.reason === "merge-way" && !hold.detail)) &&
    !open.awaitsFix &&
    open.fixJoins === false
  );
}

export function lineStanding(
  repo: Pick<BatchesRepoView, "open" | "paused" | "nextBatchAt">,
  change: LineChange,
): { standing: LineStanding; joins: LineJoins } {
  const { open } = repo;
  const joins: LineJoins = change.afterKey
    ? { kind: "behind", key: change.afterKey }
    : repo.paused != null
      ? { kind: "paused" }
      : open?.number
        ? { kind: "after-batch", number: open.number }
        : repo.nextBatchAt !== null
          ? { kind: "at", at: repo.nextBatchAt }
          : { kind: "next" };
  if (change.fix)
    return { standing: { kind: "fix" }, joins: fixGoesNext(open) ? joins : { kind: "held" } };
  const ahead = change.practiceAheadKey ?? null;
  switch (change.practice) {
    case "fits":
      return { standing: { kind: "fits" }, joins };
    case "rebuilding":
    case "waiting-repair":
      return { standing: { kind: change.practice, ahead }, joins };
  }
  const batch = open?.number != null ? { number: open.number, held: open.hold !== null } : null;
  if (change.practiceWaitsKey)
    return {
      standing: { kind: "waits-for", key: change.practiceWaitsKey },
      joins: { kind: "checked" },
    };
  if (change.practiceClashes && batch)
    return { standing: { kind: "clashes", ...batch }, joins: { kind: "rebuilt" } };
  if (change.practiceClashesKey)
    return {
      standing: { kind: "clashes-change", key: change.practiceClashesKey },
      joins: { kind: "rebuilt" },
    };
  if (change.practiceClashesWith)
    return {
      standing: { kind: "clashes-branch", branch: change.practiceClashesWith },
      joins: { kind: "rebuilt" },
    };
  if (change.practiceMoved) return { standing: { kind: "moved" }, joins: { kind: "approved" } };
  if (change.practiceRefused)
    return {
      standing: { kind: "refused", reason: change.practiceRefused },
      joins: { kind: "none" },
    };
  if (change.practiceTrying) return { standing: { kind: "trying" }, joins };
  if (change.practiceWaitsBatch && batch)
    return { standing: { kind: "waits-batch", ...batch }, joins: { kind: "checked" } };
  return { standing: { kind: "unchecked" }, joins };
}

/**
 * Where the early run with a held batch's declared fix stands. `running-failed` is a failed check
 * with others still running, which needs the batch's reading at the run's own commit.
 */
export type FixRunPhase = "running" | "running-failed" | "failed" | "passed";

/** The early run with a held batch's declared fix, or null with none. */
export function fixRunOf(open: Open): {
  fix: { taskId: string; key: string | null; title: string };
  since: number | null;
  phase: FixRunPhase;
} | null {
  // A home that recorded no `fixRun` says only `checkingFix`: a run that has not failed.
  const run =
    open.fixRun ??
    (open.checkingFix ? { ...open.checkingFix, since: null, outcome: "running" as const } : null);
  if (!run) return null;
  const { since, outcome, ...fix } = run;
  const running = open.checks !== null && open.checks.head !== open.head && open.checks.running > 0;
  return { fix, since, phase: outcome === "failed" && running ? "running-failed" : outcome };
}

/** Who has an open batch's hold, from the board's open rows; null while it is not held. */
export function openBatchHold(
  open: Open,
  rows: readonly BatchHoldRow[] | null,
): BatchHoldState | null {
  return open.hold ? batchHoldState(batchHoldFactsOf(open, open.hold, rows)) : null;
}

/** A left-out change's next step, reading its task's row from the board. */
export function leftOutStep(
  entry: BatchesRepoView["leftOut"][number],
  rows: readonly BatchHoldRow[] | null,
): LeftOutNext {
  const row = rows?.find((task) => task.id === entry.taskId);
  return leftOutNext({
    rejoins: entry.rejoins,
    review: entry.review !== null,
    ahead: entry.aheadKey !== null,
    alone: entry.alone,
    task: row
      ? {
          status: row.status,
          activity: row.activity,
          waitingCardId: row.waitingCardId,
          ...(row.waitingCardMerges ? { waitingCardMerges: true } : {}),
          ...(row.waits?.some((wait) => wait.kind === "checks" || wait.kind === "run")
            ? { checks: true }
            : {}),
        }
      : null,
  });
}
