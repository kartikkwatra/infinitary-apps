import { type CombineInput, combine, PRACTICE_REF_PREFIX } from "../../src/core/batches/combine";
import { BatchPractice } from "../../src/core/batches/practice";
import type { Forge } from "../../src/core/forge/forge";
import { type BatchRebuild, type BatchRecord, EMPTY_BATCH_RECORD } from "../../src/shared/batches";
import type { Said } from "../../src/shared/i18n/said";
import type { RepoView } from "../../src/shared/repos";
import { AT, change, type Host, run } from "./combineHost";

/**
 * One home's practice of its waiting line on the combine tests' project (`combineHost.ts`):
 * the record it reads and writes, and what it told whom (src/core/batches/practice.test.ts and
 * practice.waits.test.ts).
 */

export const SHARED = "src/report.ts";

/** An approved change that writes the shared report file its own way. */
export const report = (at: Host, taskId: string, rows: string, approvedAt: number, from?: string) =>
  change(at, {
    taskId,
    title: `feat(report): ${taskId}`,
    files: { [SHARED]: `export const rows = [${rows}];\n` },
    approvedAt,
    ...(from ? { from } : {}),
  });

export type Told = { taskId: string; reason: string; told: BatchRebuild; carries: string[] };

export function practiceAt(
  at: Host,
  start: Partial<BatchRecord> = {},
  combined: CombineInput[] = [],
  /** The approved version each task's work merged at, where it merged. */
  merged?: (taskId: string) => string | undefined,
  approved?: (taskId: string, head: string) => boolean,
  /** The open task whose own branch each branch is, where one is. */
  branchTask?: (branch: string) => string | undefined,
  /** Called once each combine is made, where the rest of the app may change the record. */
  meanwhile?: () => void,
) {
  let record: BatchRecord = { ...EMPTY_BATCH_RECORD, ...start };
  const told: Told[] = [];
  const notes: { taskId: string; text: string | Said }[] = [];
  const toldOpen: string[] = [];
  const forge = { defaultBranch: async () => "main" } as unknown as Forge;
  const repo = { id: "repo-meter", path: at.home, origin: null } as unknown as RepoView;
  const practice = new BatchPractice({
    options: {
      combine: async (input) => {
        combined.push(input);
        const made = await combine(input);
        meanwhile?.();
        return made;
      },
      forgeFor: () => forge,
      // A task closes once its work merged.
      live: (taskId) => merged?.(taskId) === undefined,
      ...(merged ? { merged } : {}),
      ...(branchTask ? { branchTask: (_repo, branch) => branchTask(branch) } : {}),
      now: () => AT,
      rebuild: ({ change: c, reason, told: t, carries }) =>
        told.push({ taskId: c.taskId, reason, told: t, carries: carries.map((x) => x.title) }),
      taskNote: (taskId, text) => notes.push({ taskId, text }),
    },
    ...(approved ? { approved: (taskId, head) => approved(taskId, head) } : {}),
    record: () => record,
    save: (_id, next) => {
      record = next;
      return next;
    },
    stillAt: () => true,
    tellOpen: (_id, c) => toldOpen.push(c.taskId),
  });
  return {
    told,
    notes,
    toldOpen,
    run: () => practice.run(repo),
    snapshot: () => practice.snapshot(repo.id, record),
    record: () => record,
    set: (next: Partial<BatchRecord>) => {
      record = { ...record, ...next };
    },
    /** The refs where the project lives that a practice published. */
    published: () =>
      run(at.bare, "for-each-ref", "--format=%(refname)", PRACTICE_REF_PREFIX)
        .split("\n")
        .filter(Boolean),
    /** The project's branches where it lives. */
    branches: () =>
      run(at.bare, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
        .split("\n")
        .filter(Boolean),
  };
}
