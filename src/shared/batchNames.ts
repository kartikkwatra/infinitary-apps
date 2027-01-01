import { z } from "zod";
import { BATCH_BRANCH_NAME_MAX, batchBranchName } from "./batchBranchName";

/**
 * A project's change from one batch branch name to another (docs/forge.md, "A new name waits for
 * the checks"): the name that waits until the project's check files hold it, and the names the
 * project left whose rules are still to come out. `RepoRegistry` keeps it beside the name in use,
 * and `BatchNames` (src/core/batches/batchNames.ts) alone decides what it says.
 */

const nameSchema = z.string().min(1).max(BATCH_BRANCH_NAME_MAX);
/** A file, with the host's default branch where it is that branch's copy and batches go into another. */
export const batchNameFileSchema = z.object({ path: z.string(), branch: z.string().optional() });
export type BatchNameFile = z.infer<typeof batchNameFileSchema>;
/** A crew task, with its key as it was filed. */
const nameTaskSchema = z.object({ id: z.string(), key: z.string() });

/**
 * Where a waiting name stands: `adding` while its task is open; `closed` once that task closed
 * without merging; `short` where the task merged, or there is none, and a check file still lacks
 * the name; `ready` once every check file has it, so the next batch takes it.
 */
export const batchNameWaitStateSchema = z.enum(["adding", "closed", "short", "ready"]);
export type BatchNameWaitState = z.infer<typeof batchNameWaitStateSchema>;

export const batchNameWaitSchema = z.object({
  name: nameSchema,
  at: z.number(),
  /** The check files that named the name in use when this was asked, by the branch they are on. */
  listed: z.record(z.string(), z.array(z.string())),
  state: batchNameWaitStateSchema,
  /** The check files the last reading found without the name. */
  lacking: z.array(batchNameFileSchema).optional(),
  /** The task that adds the name to the rules. */
  task: nameTaskSchema.optional(),
});
export type BatchNameWait = z.infer<typeof batchNameWaitSchema>;

export const batchNameLeavingSchema = z.object({
  name: nameSchema,
  at: z.number(),
  /** The task that adds the name now in use, still open when a batch took it. */
  adding: z.string().optional(),
  /** A batch under the name in use merged with its checks passed. */
  merged: z.literal(true).optional(),
  /** The task that takes this name out of the rules, and how many check files held it then. */
  task: nameTaskSchema.extend({ checks: z.number().int().nonnegative() }).optional(),
});
export type BatchNameLeaving = z.infer<typeof batchNameLeavingSchema>;

export const batchNamesSchema = z.object({
  wait: batchNameWaitSchema.optional(),
  leaving: z.array(batchNameLeavingSchema).optional(),
});
export type BatchNames = z.infer<typeof batchNamesSchema>;

/** How a new name is saved while the project's files name the one in use. */
export const batchBranchRulesSchema = z.enum(["add-first", "use-now"]);
export type BatchBranchRules = z.infer<typeof batchBranchRulesSchema>;

/** What the project's files say of the name in use, before another is saved. */
export const batchNameFilesSchema = z.object({
  /** The name in use, which the files were searched for. */
  before: nameSchema,
  /** The check files that name it, and the project's other files that do, capped at `BATCH_NAME_FILES_SHOWN`. */
  checks: z.array(batchNameFileSchema),
  others: z.array(batchNameFileSchema),
  checksCount: z.number().int().nonnegative(),
  othersCount: z.number().int().nonnegative(),
  /** Every one of those check files already holds the new name too, so nothing is left to add. */
  known: z.boolean(),
});
export type BatchNameFiles = z.infer<typeof batchNameFilesSchema>;

/** How many files of each kind the row lists; it counts the rest. */
export const BATCH_NAME_FILES_SHOWN = 20;

/** The name Settings shows as the project's choice: the waiting one, else the one in use. */
export function chosenBatchBranchName(repo: { batchBranch?: string; batchNames?: BatchNames }) {
  return repo.batchNames?.wait?.name ?? batchBranchName(repo);
}

/** Every check file a wait listed, once each, whichever branch it is on. */
export function waitFiles(wait: Pick<BatchNameWait, "listed">): string[] {
  return [...new Set(Object.values(wait.listed).flat())].sort();
}
