import { sep } from "node:path";
import type Database from "better-sqlite3";
import { PERSONAL_WORKSPACE_NAME } from "../paths";
import { pathsOf } from "./due";
import { type Froms, foreignDataFolder, movedJson, pathRulesOf } from "./pathRules";
import { readMoveRecord } from "./record";

function columns(db: Database.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as {
    name: string;
  }[];
  return new Set(rows.map((row) => row.name));
}

/**
 * Rewrites one whole-path column: a value that is the older folder or lies
 * inside it, by `fromSep`, the separator of the computer that wrote it. The
 * rest of the path takes this computer's separator.
 */
function updater(db: Database.Database, froms: Froms, to: string, fromSep: string) {
  return (table: string, column: string, where = "1") => {
    if (!columns(db, table).has(column)) return;
    const statement = db.prepare(
      `UPDATE ${table} SET ${column} = @to || replace(substr(${column}, length(@from) + 1), @fromSep, @toSep)
       WHERE (${where}) AND (${column} = @from OR substr(${column}, 1, length(@prefix)) = @prefix)`,
    );
    for (const from of froms)
      statement.run({ from, to, prefix: `${from}${fromSep}`, fromSep, toSep: sep });
  };
}

/**
 * A task's project folder and working copy name this Mac, so a folder move
 * rewrites both for every row. Its conversation file names the computer that
 * holds the conversation: this Mac's when `device_id` is null, and the other
 * computer's otherwise, which stays as it is (INF-416 piece C, finding R8).
 */
export function rewriteTaskFolders(
  db: Database.Database,
  froms: Froms,
  to: string,
  fromSep: string = sep,
): void {
  const update = updater(db, froms, to, fromSep);
  update("tasks", "repo_dir");
  update("tasks", "worktree_dir");
  // The resume token is on the task's execution row (INF-1296 piece 3), or
  // on the task row of a database from before it.
  const running = columns(db, "task_execution").has("session_file") ? "task_execution" : "tasks";
  const here = columns(db, running).has("device_id") ? "device_id IS NULL" : "1";
  update(running, "session_file", here);
}

/**
 * The whole-path columns of the main database (docs/saved-data-compatibility.md,
 * "The one-time move"): a project's folder, a task's project and working
 * copy and a Pi crewmate's session file. A task held on another computer
 * keeps its conversation file, which names that computer's file. Its project
 * folder and working copy name this Mac's, so they are rewritten with every
 * other task's (`rewriteTaskFolders`). A home that already moved is repaired
 * the next time it opens (`repairMovedTaskFolders`).
 */
export function rewriteRecordPaths(
  db: Database.Database,
  froms: Froms,
  to: string,
  fromSep: string = sep,
): void {
  const update = updater(db, froms, to, fromSep);
  update("repos", "path");
  rewriteTaskFolders(db, froms, to, fromSep);
  // i18n-exempt: SQL
  if (columns(db, "plugins").has("source")) update("plugins", "spec", "source = 'path'");
  // Settings hold JSON: the Firstmate's own session file is one.
  // i18n-exempt: SQL
  const settings = db.prepare("SELECT key, value FROM settings").all() as {
    key: string;
    value: string;
  }[];
  // i18n-exempt: SQL
  const write = db.prepare("UPDATE settings SET value = ? WHERE key = ?");
  for (const row of settings) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    const moved = JSON.stringify(movedJson(parsed, froms, to, fromSep));
    if (moved !== JSON.stringify(parsed)) write.run(moved, row.key);
  }
}

/**
 * A home that already moved still names the older folder on a task held
 * elsewhere: that move skipped the row. The next open applies the same
 * rewrite from the move's record. A folder the person kept is left alone,
 * and so is a move that has not committed. Idempotent: a path already in
 * the new folder matches nothing.
 */
export function repairMovedTaskFolders(userDataDir: string, db: Database.Database): void {
  const record = readMoveRecord(userDataDir);
  if (!record || record.state === "kept-own") return;
  if (record.state !== "done" && record.state !== "committed") return;
  db.transaction(() => rewriteTaskFolders(db, pathsOf(record.from), record.to))();
}

/**
 * A home that moved here from another kind of computer, before the arrive
 * read the old home's paths with that home's rules (#1550), still names the
 * old data folder: its personal workspace, its tasks' working copies and its
 * settings. The next open makes the rewrite the arrive makes now. Projects
 * that landed in a folder named after their whole old path keep it: their
 * records already name that folder. Idempotent: once rewritten, the personal
 * workspace names this computer's form.
 */
export function repairForeignHomePaths(userDataDir: string, db: Database.Database): void {
  if (!columns(db, "repos").has("path")) return;
  // i18n-exempt: SQL
  const personal = db
    .prepare("SELECT path FROM repos WHERE name = ?")
    .get(PERSONAL_WORKSPACE_NAME) as { path: string } | undefined;
  if (!personal) return;
  const from = foreignDataFolder(personal.path);
  if (!from) return;
  const fromSep = pathRulesOf(personal.path).sep;
  db.transaction(() => rewriteRecordPaths(db, [from], userDataDir, fromSep))();
}
