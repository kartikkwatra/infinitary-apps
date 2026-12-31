import { BATCH_BRANCH_PREFIX, batchNameOfBranch } from "@shared/batchBranchName";
import type { BatchHold, BatchRecord } from "@shared/batches";
import { isRedCheckState } from "@shared/checkSnapshot";
import type { ForgeCheck, ForgeChecks } from "../forge";
import { awaitingWorkflows, lackingWorkflows, mayStillRegister } from "../forge/awaitedWorkflows";

/** A workflow a batch's checks ran, by the host's id for it and the event that started it. */
export type BatchWorkflow = NonNullable<BatchRecord["workflows"]>[number];

/**
 * A check as a batch counts it. `unrun` is on a row the app adds for what the last batch ran and
 * a rule on that batch's branch name may have kept from running here: that workflow or check.
 */
export type BatchItem = ForgeCheck & { unrun?: string };

const same = (
  a: { workflow?: number; event?: string },
  b: Pick<BatchWorkflow, "workflow" | "event">,
) => a.workflow === b.workflow && a.event === b.event;

/** The checks of `workflow` that `items` only skip, each name once in a fixed order. */
function skippedIn(
  items: readonly ForgeCheck[],
  workflow: Pick<BatchWorkflow, "workflow" | "event">,
): string[] {
  const own = items.filter((item) => !item.awaited && same(item, workflow));
  const ran = new Set(own.filter((item) => item.state !== "skipped").map((item) => item.name));
  return [...new Set(own.map((item) => item.name))].filter((name) => !ran.has(name)).sort();
}

/**
 * The workflows a finished reading ran, each once in a fixed order with the checks it only
 * skipped; undefined while any row
 * is pending, the reading is incomplete or unreadable, no row names its workflow (a host
 * whose checks are not workflow runs), or a row stands for one that did not run and nobody
 * answered yet, so the next batch still expects it.
 */
export function workflowsRan(
  checks: Pick<ForgeChecks, "complete" | "problem">,
  items: readonly ForgeCheck[],
): BatchWorkflow[] | undefined {
  if (checks.complete === false || checks.problem) return undefined;
  if (items.some((item) => item.state === "pending")) return undefined;
  if (items.some((item) => item.awaited && isRedCheckState(item.state))) return undefined;
  const ran: BatchWorkflow[] = [];
  for (const item of items) {
    if (item.awaited || item.workflow === undefined || item.event === undefined) continue;
    const workflow = {
      workflow: item.workflow,
      event: item.event,
      name: item.workflowName ?? item.name,
    };
    if (ran.some((known) => same(known, workflow))) continue;
    const skipped = skippedIn(items, workflow);
    ran.push({ ...workflow, ...(skipped.length ? { skipped } : {}) });
  }
  ran.sort((a, b) => a.workflow - b.workflow || a.event.localeCompare(b.event));
  return ran.length ? ran : undefined;
}

/** The batch branch name `BatchRecord.workflows` was read under. */
const readUnder = (record: BatchRecord): string => record.workflowsOn ?? BATCH_BRANCH_PREFIX;

const nameOf = (branch: string): string => batchNameOfBranch(branch) ?? BATCH_BRANCH_PREFIX;

/** The record with the workflows `branch`'s finished reading ran, for the next batch; itself where they stand. */
export function withWorkflows(
  record: BatchRecord,
  branch: string,
  workflows: BatchWorkflow[],
): BatchRecord {
  const name = nameOf(branch);
  if (name === readUnder(record) && JSON.stringify(workflows) === JSON.stringify(record.workflows))
    return record;
  const { workflowsOn: _before, ...rest } = record;
  return { ...rest, workflows, ...(name === BATCH_BRANCH_PREFIX ? {} : { workflowsOn: name }) };
}

/**
 * A batch version's checks as the batch counts them, at its own commit or an early run's: the
 * failed ones answered on a rerun passed, and each workflow the last finished batch ran waited
 * for a while after the push (docs/forge.md, "A batch's own workflows").
 *
 * One that still never started is read without, since its paths may leave the version out; but on
 * the first batch under another branch name it counts as failed, since a rule on the old name may
 * be all that kept it from starting ("A project's batch branch name"). So does a check that batch
 * skips and the last finished one did not: a GitHub `pull_request` workflow cannot start by the
 * name of the pull request's own branch, so such a rule sits on a job and skips it.
 */
export function batchItems(
  checks: ForgeChecks,
  record: BatchRecord,
  version: {
    branch: string;
    head: string;
    /** When this version reached the host. */
    pushed: number;
    now: number;
    /** Whether the pull request conflicts, when GitHub starts no workflow on any branch. */
    conflicts: boolean;
  },
): BatchItem[] {
  const { workflows, repairSet } = record;
  const renamed = nameOf(version.branch) !== readUnder(record);
  const whole = checks.complete !== false && !checks.problem && !version.conflicts;
  const missing =
    renamed && whole
      ? [
          ...(mayStillRegister(version.pushed, version.now)
            ? []
            : neverStarted(checks.items, workflows)),
          ...newlySkipped(checks.items, workflows),
        ]
      : [];
  const answered = repairSet?.passed?.head === version.head ? repairSet.passed.checks : [];
  return awaitingWorkflows(
    [...checks.items, ...missing].map((item) =>
      isRedCheckState(item.state) && answered.includes(item.name)
        ? { ...item, state: "success" as const }
        : item,
    ),
    workflows,
    version.pushed,
    version.now,
  );
}

function neverStarted(items: readonly ForgeCheck[], expected?: BatchWorkflow[]): BatchItem[] {
  return lackingWorkflows(items, expected, "failure").map((row) => ({
    ...row,
    unrun: row.workflowName,
  }));
}

/**
 * One failed row for each check of the `expected` workflows that `items` skip and the reading
 * those come from did not. It is told by the skipped name, never by one that ran: a matrix job,
 * or one that calls another workflow, goes by a shorter name of its own while it is skipped.
 * Beside a failed check of its workflow no rule is suspected: the host skips the jobs that need it.
 */
function newlySkipped(items: readonly ForgeCheck[], expected: BatchWorkflow[] = []): BatchItem[] {
  return expected.flatMap((last) => {
    const { workflow, event, name: workflowName, skipped = [] } = last;
    const failed = items.some((item) => same(item, last) && isRedCheckState(item.state));
    return skippedIn(items, last)
      .filter((name) => !skipped.includes(name))
      .map((name) => ({
        // i18n-exempt: a check row named as a workflow that never started is
        name: `${name} (skipped)`,
        state: "failure" as const,
        awaited: true as const,
        ...(failed ? {} : { unrun: name }),
        workflow,
        workflowName,
        event,
      }));
  });
}

/** What a hold says of what did not run on `branch`, the first under its name. */
export function notStartedOn(
  items: readonly BatchItem[],
  record: BatchRecord,
  branch: string,
): Pick<BatchHold, "notStarted"> {
  const checks = new Map(
    items.flatMap(({ name, state, unrun }) =>
      unrun && isRedCheckState(state) ? [[name, unrun] as const] : [],
    ),
  );
  return checks.size
    ? { notStarted: { checks: [...checks.values()], branch, before: readUnder(record) } }
    : {};
}
