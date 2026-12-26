import type { AppDatabase } from "./db";
import { prepared } from "./statements";

// Only database inputs survive a pass. A clock, a running job or a computer's
// reach can change without any write, so posture itself must always run again.
const columns = {
  inbox: "recipient",
  cards: "id",
  task_events: "task_id",
  task_links: "to_id",
  tasks: "parent_id",
} as const;
type Source = keyof typeof columns;
type Inputs = {
  inbox: "emptyWindow" | "outage" | "stuck";
  cards: "putOff" | "awaiting";
  task_events: "reportWait";
  task_links: "incoming";
  tasks: "children";
};
type Reads = Map<Inputs[Source], unknown>;
type Pass = { version: number; active: boolean; reads: Map<Source, Map<string, Reads>> };
const passes = new WeakMap<AppDatabase, Pass>();

function watch(db: AppDatabase): Pass {
  const pass: Pass = { version: -1, active: false, reads: new Map() };
  // Like the feed projection, watch the connection, not just one store's
  // writes. A rollback may evict a fact but can never populate one.
  db.function("fm_presentation_drop", (source: Source, id: string | null) => {
    if (id !== null) pass.reads.get(source)?.delete(id);
    if (source === "cards") pass.reads.get(source)?.delete("");
    return null;
  });
  for (const [source, column] of Object.entries(columns)) {
    for (const action of ["INSERT", "UPDATE", "DELETE"]) {
      // i18n-exempt: SQL for connection-local triggers
      const drop = (side: string) => `SELECT fm_presentation_drop('${source}', ${side}.${column});`;
      const sides = action === "INSERT" ? ["NEW"] : action === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
      // i18n-exempt: SQL for connection-local triggers
      const affected = sides.map((side) =>
        source === "task_events" ? `${side}.kind = 'report'` : `${side}.${column} IS NOT NULL`,
      );
      // i18n-exempt: SQL for connection-local triggers
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS fm_presentation_${source}_${action} AFTER ${action} ON ${source}
        WHEN ${affected.join(" OR ")} BEGIN ${sides.map(drop).join(" ")} END`);
    }
  }
  passes.set(db, pass);
  return pass;
}

export function withPresentationReads<T>(db: AppDatabase, run: () => T): T {
  if (db.inTransaction) return run();
  let pass = passes.get(db);
  if (!pass) {
    try {
      pass = watch(db);
    } catch {
      // A busy connection can refuse to install a function. Without all
      // its triggers the projection must read through to the stores.
      return run();
    }
  }
  if (pass.active) return run();
  // i18n-exempt: SQL, never shown to a person
  const version = prepared(db, "PRAGMA data_version").pluck().get() as number;
  if (version !== pass.version) pass.reads.clear();
  pass.version = version;
  pass.active = true;
  try {
    return run();
  } finally {
    pass.active = false;
  }
}

/** A store's private database input, only while projecting live rows. */
export function presentationRead<T, S extends Source>(
  db: AppDatabase,
  source: S,
  id: string,
  fact: Inputs[S],
  read: () => T,
): T {
  const pass = passes.get(db);
  if (!pass?.active || db.inTransaction) return read();
  let rows = pass.reads.get(source);
  if (!rows) {
    rows = new Map();
    pass.reads.set(source, rows);
  }
  let facts = rows.get(id);
  if (!facts) {
    // Bound even a stream of closed tasks and cards that never change again.
    if (rows.size >= 4096) {
      const oldest = rows.keys().next();
      if (!oldest.done) rows.delete(oldest.value);
    }
    facts = new Map();
    rows.set(id, facts);
  }
  if (!facts.has(fact)) facts.set(fact, read());
  return facts.get(fact) as T;
}
