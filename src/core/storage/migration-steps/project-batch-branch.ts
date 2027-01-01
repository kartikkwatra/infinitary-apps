import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * The batch branch name a project set (docs/saved-data/project-batch-branch.md): null on every
 * existing row, which reads as the app's own `infinitary-batch/`. `RepoRegistry` is the only
 * writer. Dropping the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "repos", "batch_branch", "TEXT");
