import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * A project's batch branch names on their way in and out (docs/saved-data/project-batch-names.md):
 * null on every existing row, which reads as neither. `RepoRegistry` is the only writer. Dropping
 * the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "repos", "batch_names_json", "TEXT");
