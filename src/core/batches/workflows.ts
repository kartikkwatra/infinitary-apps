import { BATCH_BRANCH_PREFIX, batchNameOfBranch } from "@shared/batchBranchName";
import type { BatchHold, BatchRecord } from "@shared/batches";
import { isRedCheckState } from "@shared/checkSnapshot";
import type { ForgeCheck, ForgeChecks, ForgeJob } from "../forge";
import { awaitingWorkflows, lackingWorkflows, mayStillRegister } from "../forge/awaitedWorkflows";

/** A workflow a batch's checks ran, by the host's id for it and the event that started it. */
export type BatchWorkflow = NonNullable<BatchRecord["workflows"]>[number];

/**
 * A check as a batch counts it. `unrun` is on a row the app adds for what the last batch ran and
 * a rule on that batch's branch name may have kept from running here: that workflow, job or check.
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

/** What a finished batch reading ran, as the project's record keeps it for the next batch. */
export type BatchRan = Pick<BatchRecord, "workflows" | "jobs">;

/**
 * What a finished reading ran: its workflows, each once in a fixed order with the checks it
 * only skipped, and the jobs its host names (`ForgeChecks.jobs`). Undefined while any row is
 * pending, the reading is incomplete or unreadable, it names neither, or a row stands for one
 * that did not run and nobody answered yet, so the next batch still expects it. Once such a row
 * is answered, a reading that names neither expects nothing of the next batch.
 */
export function batchRan(
  checks: Pick<ForgeChecks, "complete" | "problem" | "jobs">,
  items: readonly ForgeCheck[],
): BatchRan | undefined {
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
  const jobs = [...didRun(checks.jobs ?? [])].sort();
  if (!ran.length && !jobs.length && !items.some((item) => item.awaited)) return undefined;
  return { ...(ran.length ? { workflows: ran } : {}), ...(jobs.length ? { jobs } : {}) };
}

/** The jobs that ran to an end, whatever it was. */
const didRun = (jobs: readonly ForgeJob[]): Set<string> =>
  new Set(
    jobs.filter(({ state }) => state !== "skipped" && state !== "pending").map(({ name }) => name),
  );

/** The batch branch name `BatchRecord.workflows` and `BatchRecord.jobs` were read under. */
const readUnder = (record: BatchRecord): string => record.workflowsOn ?? BATCH_BRANCH_PREFIX;

const nameOf = (branch: string): string => batchNameOfBranch(branch) ?? BATCH_BRANCH_PREFIX;

/** The record with what `branch`'s finished reading ran, for the next batch; itself where it stands. */
export function withRan(record: BatchRecord, branch: string, ran: BatchRan): BatchRecord {
  const name = nameOf(branch);
  const { workflowsOn: _on, workflows, jobs, ...rest } = record;
  if (
    name === readUnder(record) &&
    JSON.stringify([ran.workflows, ran.jobs]) === JSON.stringify([workflows, jobs])
  )
    return record;
  return { ...rest, ...ran, ...(name === BATCH_BRANCH_PREFIX ? {} : { workflowsOn: name }) };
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
 * name of the pull request's own branch, so such a rule sits on a job and skips it. Where no
 * check names its workflow, that batch's jobs are compared by their names (`missingJobs`).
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
          ...missingJobs(checks, record.jobs, mayStillRegister(version.pushed, version.now)),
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

/**
 * A row for each `expected` job, by its name, that `checks` did not run: a failed one at once
 * where the reading skips it, as a skipped check of a workflow, and otherwise a pending one while
 * it may still start. A job may be made only once the ones before it ended, such as another
 * service's check, so one that is absent is still waited for while anything runs.
 */
function missingJobs(
  { items, jobs }: Pick<ForgeChecks, "items" | "jobs">,
  expected: readonly string[] = [],
  early: boolean,
): BatchItem[] {
  if (!jobs) return [];
  const present = new Set(jobs.filter(({ state }) => state !== "skipped").map(({ name }) => name));
  const listed = new Set(jobs.map(({ name }) => name));
  const failed = jobs.some(({ state }) => isRedCheckState(state));
  const waits = early || items.some((item) => item.state === "pending");
  return expected
    .filter((name) => !present.has(name))
    .map((name): BatchItem => {
      if (listed.has(name))
        return {
          // i18n-exempt: a check row named as a workflow's skipped check is
          name: `${name} (skipped)`,
          state: "failure",
          awaited: true,
          ...(failed ? {} : { unrun: name }),
        };
      return {
        // i18n-exempt: a check row named as a workflow that never started is
        name: `${name} (not started)`,
        state: waits ? "pending" : "failure",
        awaited: true,
        summary: true,
        unrun: name,
      };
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
