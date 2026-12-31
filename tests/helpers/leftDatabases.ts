import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";

/**
 * A crewmate's own database, as its program leaves it in the task's folder:
 * closed, or stopped with its log or its undo journal still beside it. Real
 * SQLite writes every file; a stop is the files as they stand while the
 * program still has them open.
 */
export const LEFT = ["closed", "its log", "its undo journal"] as const;
export type Left = (typeof LEFT)[number];

const SIDES = ["", "-wal", "-shm", "-journal"];

/** Rows of the log's own that are already folded into the file, so the file alone reads as an older database. */
const UNFOLDED = 13;

/** Adds steps `first` to `last` to the database at `file`, made when it is not there, and leaves it as `left` says. */
export function writeSteps(file: string, first: number, last: number, left: Left): void {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  const stopped = mkdtempSync(join(dirname(file), "stopped-"));
  try {
    db.pragma(`journal_mode = ${left === "its undo journal" ? "delete" : "wal"}`);
    db.pragma("wal_autocheckpoint = 0");
    db.exec(
      "CREATE TABLE IF NOT EXISTS steps (id INTEGER PRIMARY KEY, words TEXT); CREATE INDEX IF NOT EXISTS steps_words ON steps (words)",
    );
    const add = db.prepare("INSERT INTO steps VALUES (?, ?)");
    for (let step = first; step <= last; step++) {
      add.run(step, `step ${step} ${"measured ".repeat(100)}`);
      if (step === last - UNFOLDED && left === "its log") db.pragma("wal_checkpoint(TRUNCATE)");
    }
    if (left === "its undo journal") {
      // A change too large for the page cache is part written into the file before it commits.
      db.pragma("cache_size = 5");
      db.exec("BEGIN; UPDATE steps SET words = 'half made ' || words");
    }
    if (left !== "closed") copyWhole(file, join(stopped, basename(file)));
    if (db.inTransaction) db.exec("ROLLBACK");
  } finally {
    db.close();
  }
  if (left !== "closed") {
    for (const side of SIDES) rmSync(`${file}${side}`, { force: true });
    for (const name of readdirSync(stopped))
      renameSync(join(stopped, name), join(dirname(file), name));
  }
  rmSync(stopped, { recursive: true });
}

/** What the next program to open the database would read, on a copy, so reading it changes nothing. */
export function stepsRead(file: string, scratch: string): string {
  const copy = join(mkdtempSync(join(scratch, "read-")), "copy.db");
  copyWhole(file, copy);
  let db: Database.Database | undefined;
  try {
    db = new Database(copy, { fileMustExist: true });
    const { rows, newest, half } = db
      .prepare(
        "SELECT count(*) rows, max(id) newest, total(words LIKE 'half made %') half FROM steps NOT INDEXED",
      )
      .get() as { rows: number; newest: number; half: number };
    const check = db.pragma("integrity_check", { simple: true });
    return `${rows} rows to step ${newest}, ${half} half made, check ${check === "ok" ? "ok" : "fails"}`;
  } catch (caught) {
    return String(caught);
  } finally {
    db?.close();
  }
}

/** The files at `file`'s name, as SQLite names them. */
export function sidesOf(file: string): string[] {
  return SIDES.filter((side) => existsSync(`${file}${side}`));
}

function copyWhole(from: string, to: string): void {
  for (const side of SIDES)
    if (existsSync(`${from}${side}`)) cpSync(`${from}${side}`, `${to}${side}`);
}
