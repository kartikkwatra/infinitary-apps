import type Database from "better-sqlite3";

export type StatementRun = {
  method: "all" | "get" | "iterate" | "run";
  source: string;
  args: unknown[];
  rows: unknown[];
};

/** Watch the native handoff, including statements prepared before the trigger, on every connection. */
export function watchStatements(probe: Database.Statement, record: (run: StatementRun) => void) {
  const statement = Object.getPrototypeOf(probe) as Database.Statement;
  const { get, all, iterate, run } = statement;
  statement.get = function (...args: unknown[]) {
    const row = get.apply(this, args as never);
    record({ method: "get", source: this.source, args, rows: row === undefined ? [] : [row] });
    return row;
  };
  statement.all = function (...args: unknown[]) {
    const rows = all.apply(this, args as never);
    record({ method: "all", source: this.source, args, rows });
    return rows;
  };
  statement.iterate = function* (...args: unknown[]) {
    const rows: unknown[] = [];
    try {
      for (const row of iterate.apply(this, args as never)) {
        rows.push(row);
        yield row;
      }
    } finally {
      record({ method: "iterate", source: this.source, args, rows });
    }
  };
  statement.run = function (...args: unknown[]) {
    const result = run.apply(this, args as never);
    record({ method: "run", source: this.source, args, rows: [] });
    return result;
  };
  return () => {
    Object.assign(statement, { get, all, iterate, run });
  };
}

export function statementsDuring<T>(db: Database.Database, read: () => T) {
  const runs: StatementRun[] = [];
  const restore = watchStatements(db.prepare("SELECT 1"), (run) => runs.push(run));
  try {
    return { result: read(), runs };
  } finally {
    restore();
  }
}
