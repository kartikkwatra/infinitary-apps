import { performance } from "node:perf_hooks";
import type { AppDatabase } from "./db";
import { outsideMarkIn } from "./outsideDataScrub";
import { prepared } from "./statements";
import { COMPACTION_CANDIDATE } from "./taskEventCompaction";

/**
 * An event that may hold words from outside (`rewriteOutside`), such as an
 * older steer or a call that sent nothing.
 */
// i18n-exempt: SQL, never shown to a person
export const OUTSIDE_EVENT = `(${outsideMarkIn("text")} OR ${outsideMarkIn("data_json")})`;

/**
 * A set of timeline lines kept in a table of its own: the lines its rule
 * matches, keyed by the columns its reads seek by and then the line's id, so
 * the table is its own index. Its columns are named apart from
 * `task_events`' own, so a read joining the two can test the rule, which
 * names that table's columns bare, against the line itself.
 */
type TaskEventSet = {
  readonly name: string;
  readonly table: string;
  /** Matches a `task_events` row by its own columns, named bare. */
  readonly rule: string;
  /** The key's columns before `event_id`, and the `task_events` columns that fill them. */
  readonly columns: readonly {
    readonly name: string;
    readonly from: string;
    readonly type: string;
  }[];
};

/**
 * Building these two as partial indexes read every line of the record on the
 * main thread whenever their rule changed: 3.4 to 7.3 s at the first start of
 * an update on a record of 1.3 million lines (INF-20978). Their tables fill a
 * slice of lines at a time after the start instead (`scheduleTaskEventSets`),
 * and triggers keep them current meanwhile, whoever writes.
 */
// i18n-exempt: SQL, never shown to a person
export const TASK_EVENT_SETS = {
  compaction: {
    name: "compaction",
    table: "task_events_compactable",
    rule: COMPACTION_CANDIDATE,
    columns: [
      { name: "event_task", from: "task_id", type: "TEXT NOT NULL" },
      { name: "event_at", from: "at", type: "INTEGER NOT NULL" },
    ],
  },
  outside: {
    name: "outside",
    table: "task_events_outside_lines",
    rule: OUTSIDE_EVENT,
    columns: [],
  },
} as const satisfies Record<string, TaskEventSet>;

export type TaskEventSetName = keyof typeof TASK_EVENT_SETS;

const SETS: readonly TaskEventSet[] = Object.values(TASK_EVENT_SETS);

/** How long a fill rests after a step that failed before it tries again. */
const TASK_EVENT_SET_RETRY_MS = 1_000;

/**
 * Lines one fill step reads. On a copy of a record of 1.3 million lines, half
 * of them compaction candidates, a step of 2,000 took 12 ms at the median and
 * up to 0.3 s on a computer under heavy load; half as many halves both.
 */
export const TASK_EVENT_SET_STEP_ROWS = 1_000;

function tableSql(set: TaskEventSet): string {
  // i18n-exempt: SQL, never shown to a person
  if (set.columns.length === 0) return `CREATE TABLE ${set.table} (event_id INTEGER PRIMARY KEY)`;
  const columns = set.columns.map((column) => `${column.name} ${column.type}, `).join("");
  const key = [...set.columns.map((column) => column.name), "event_id"].join(", ");
  // i18n-exempt: SQL, never shown to a person
  return `CREATE TABLE ${set.table} (${columns}event_id INTEGER NOT NULL, PRIMARY KEY (${key})) WITHOUT ROWID`;
}

/** The entry of the line a trigger's `OLD` names, sought by the table's whole key. */
function oldEntry(set: TaskEventSet): string {
  // i18n-exempt: SQL, never shown to a person
  return [
    ...set.columns.map((column) => `${column.name} = OLD.${column.from}`),
    "event_id = OLD.id",
  ].join(" AND ");
}

/** Copies the matching lines among `task_events` rows `where` selects into the set's table. */
function copySql(set: TaskEventSet, where: string): string {
  const names = ["event_id", ...set.columns.map((column) => column.name)].join(", ");
  const from = ["id", ...set.columns.map((column) => column.from)].join(", ");
  // i18n-exempt: SQL, never shown to a person
  return `INSERT OR REPLACE INTO ${set.table} (${names})
    SELECT ${from} FROM task_events WHERE ${where} AND (${set.rule})`;
}

/**
 * The triggers that keep a set current. Each reads the written line again by
 * its id, so the rule's bare column names need no `NEW.` and stay the same
 * text the reads test. An update of any column tests the line again: a rule
 * may read any of them. A row an `INSERT OR REPLACE` removes fires no delete
 * trigger, so its entry may stay; every read joins the line itself, where
 * it no longer is, and an id is never given again (`AUTOINCREMENT`).
 */
function triggerSql(set: TaskEventSet): Record<string, string> {
  // i18n-exempt: SQL, never shown to a person
  return {
    [`${set.table}_insert`]: `CREATE TRIGGER ${set.table}_insert AFTER INSERT ON task_events BEGIN
    ${copySql(set, "id = NEW.id")}; END`,
    [`${set.table}_update`]: `CREATE TRIGGER ${set.table}_update AFTER UPDATE ON task_events BEGIN
    DELETE FROM ${set.table} WHERE ${oldEntry(set)};
    ${copySql(set, "id = NEW.id")}; END`,
    [`${set.table}_delete`]: `CREATE TRIGGER ${set.table}_delete AFTER DELETE ON task_events BEGIN
    DELETE FROM ${set.table} WHERE ${oldEntry(set)}; END`,
  };
}

/** Every trigger the sets put on `task_events`; dropping these and the sets' tables reverses them. */
export const TASK_EVENT_SET_TRIGGER_NAMES = SETS.flatMap((set) => Object.keys(triggerSql(set)));

function normalize(sql: string | null | undefined): string {
  return (sql ?? "").replace(/\s+/g, " ").trim();
}

/** What a set's table and triggers are made of: a set made from other words starts over. */
function ruleOf(set: TaskEventSet): string {
  return normalize([tableSql(set), ...Object.values(triggerSql(set))].join(";"));
}

function schemaSql(db: AppDatabase, type: string, name: string): string | undefined {
  const row = db
    // i18n-exempt: SQL, never shown to a person
    .prepare("SELECT sql FROM sqlite_master WHERE type = ? AND name = ?")
    .get(type, name) as { sql: string | null } | undefined;
  return row ? normalize(row.sql) : undefined;
}

/**
 * Whether the set's table and triggers stand as this build makes them, under
 * its recorded rule. A migration that rebuilds `task_events` drops the
 * triggers, and lines written meanwhile were never seen, so a set missing one
 * fills again from nothing.
 */
function current(db: AppDatabase, set: TaskEventSet): boolean {
  const kept = db
    // i18n-exempt: SQL, never shown to a person
    .prepare("SELECT rule FROM task_event_sets WHERE name = ?")
    .get(set.name) as { rule: string } | undefined;
  if (kept?.rule !== ruleOf(set)) return false;
  if (schemaSql(db, "table", set.table) !== normalize(tableSql(set))) return false;
  return Object.entries(triggerSql(set)).every(
    ([name, sql]) => schemaSql(db, "trigger", name) === normalize(sql),
  );
}

/**
 * Makes each set's table and triggers as this build defines them, emptied to
 * fill from the record's first line, where they are missing or made from
 * other words; a set already current keeps its rows and its place. No saved
 * format or migration version: an older build ignores the tables, and its
 * writes still keep them current through the triggers.
 */
export function installTaskEventSets(db: AppDatabase): void {
  db.transaction(() => {
    // i18n-exempt: SQL, never shown to a person
    db.exec(`CREATE TABLE IF NOT EXISTS task_event_sets (
      name TEXT PRIMARY KEY,
      rule TEXT NOT NULL,
      after_id INTEGER
    )`);
    for (const set of SETS) {
      if (current(db, set)) continue;
      for (const name of Object.keys(triggerSql(set))) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
      db.exec(`DROP TABLE IF EXISTS ${set.table}`);
      db.exec(tableSql(set));
      for (const sql of Object.values(triggerSql(set))) db.exec(sql);
      db.prepare(
        // i18n-exempt: SQL, never shown to a person
        "INSERT OR REPLACE INTO task_event_sets (name, rule, after_id) VALUES (?, ?, 0)",
      ).run(set.name, ruleOf(set));
    }
  })();
}

/**
 * Whether the set holds every line its rule matches: its fill has passed the
 * record's last line. Until then a read tests the rule on the lines itself.
 */
export function taskEventSetFilled(db: AppDatabase, name: TaskEventSetName): boolean {
  let row: { after_id: number | null } | undefined;
  try {
    row = prepared(
      db,
      // i18n-exempt: SQL, never shown to a person
      "SELECT after_id FROM task_event_sets WHERE name = ?",
    ).get(name) as typeof row;
  } catch (caught) {
    // A record opened short of the current version has no sets yet.
    if (/no such table/.test(String(caught))) return false;
    throw caught;
  }
  return row !== undefined && row.after_id === null;
}

/** The lowest place any set still has to fill from, or null when every one is full. */
function fillFrom(db: AppDatabase): number | null {
  // i18n-exempt: SQL, never shown to a person
  const sql = "SELECT MIN(after_id) AS after FROM task_event_sets WHERE after_id IS NOT NULL";
  return (prepared(db, sql).get() as { after: number | null }).after;
}

/** The last line of the `rows` lines after `after`, or null when none is left. */
function sliceEnd(db: AppDatabase, after: number, rows: number): number | null {
  // i18n-exempt: SQL, never shown to a person
  const sql = `SELECT MAX(id) AS last FROM (SELECT id FROM task_events WHERE id > ? ORDER BY id LIMIT ?)`;
  return (prepared(db, sql).get(after, rows) as { last: number | null }).last;
}

/**
 * Fills every unfilled set with the matching lines in (`after`, `through`]
 * and moves its place there; a set whose place passes the record's last line
 * is full. One write, so a line written meanwhile is either in the slice as
 * it now stands or caught by a trigger. Answers whether any set has more to fill.
 */
export function fillTaskEventSets(db: AppDatabase, through: number | null): boolean {
  return db.transaction(() => {
    // i18n-exempt: SQL, never shown to a person
    const last = (
      prepared(db, "SELECT MAX(id) AS last FROM task_events").get() as {
        last: number | null;
      }
    ).last;
    const unfilled = prepared(
      db,
      // i18n-exempt: SQL, never shown to a person
      "SELECT name, after_id FROM task_event_sets WHERE after_id IS NOT NULL",
    ).all() as { name: string; after_id: number }[];
    let more = false;
    for (const { name, after_id: after } of unfilled) {
      const set = SETS.find((each) => each.name === name);
      if (!set) continue;
      const end = through === null ? after : Math.max(after, through);
      // i18n-exempt: SQL, never shown to a person
      if (end > after) prepared(db, copySql(set, "id > ? AND id <= ?")).run(after, end);
      const done = last === null || end >= last;
      prepared(
        db,
        // i18n-exempt: SQL, never shown to a person
        "UPDATE task_event_sets SET after_id = ? WHERE name = ?",
      ).run(done ? null : end, name);
      if (!done) more = true;
    }
    return more;
  })();
}

/** Fills every set at once, for an open that builds its indexes in place. */
export function fillTaskEventSetsNow(db: AppDatabase): void {
  for (;;) {
    const after = fillFrom(db);
    if (after === null) return;
    const more = fillTaskEventSets(db, sliceEnd(db, after, 50_000));
    if (!more) return;
  }
}

export type ScheduleTaskEventSetsOptions = {
  db: AppDatabase;
  /**
   * Reads the slice of lines after a rowid in the record process and answers
   * its last rowid, so the step finds their pages in the system's file cache.
   */
  warm?: (afterRowid: number, limit: number) => Promise<number | null>;
  log?: (line: string) => void;
  rows?: number;
};

/**
 * Fills the sets a slice at a time after the start, resting after each step
 * as long as it took, so the main thread never holds a whole fill.
 * Answers its cancel.
 */
export function scheduleTaskEventSets(options: ScheduleTaskEventSetsOptions): () => void {
  const { db, warm, log } = options;
  const rows = options.rows ?? TASK_EVENT_SET_STEP_ROWS;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = performance.now();
  let stepping = 0;
  let steps = 0;
  let lastFailure: string | undefined;
  const later = (ms: number) => {
    if (cancelled) return;
    timer = setTimeout(() => void turn(), ms);
    timer.unref?.();
  };
  const turn = async () => {
    timer = undefined;
    if (cancelled || !db.open) return;
    try {
      const after = fillFrom(db);
      if (after === null) return;
      let through: number | null | undefined;
      if (warm) {
        try {
          through = await warm(after, rows);
        } catch {
          // Warming only saves this thread's reads; the step finds its own slice.
        }
        if (cancelled || !db.open) return;
      }
      const stepStart = performance.now();
      const more = fillTaskEventSets(db, through ?? sliceEnd(db, after, rows));
      const took = performance.now() - stepStart;
      stepping += took;
      steps += 1;
      if (!more) {
        log?.(
          // i18n-exempt: a developer log line
          `[start] timeline sets filled in ${steps} steps: ${Math.round(stepping)} ms of steps over ${Math.round(performance.now() - began)} ms`,
        );
        return;
      }
      later(took);
    } catch (caught) {
      // i18n-exempt: a developer log line
      const line = `[start] filling the timeline sets failed: ${String(caught)}`;
      if (line !== lastFailure) log?.(line);
      lastFailure = line;
      // Reads test the rule themselves until the set is full, so a failed step costs only time.
      later(TASK_EVENT_SET_RETRY_MS);
    }
  };
  later(0);
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
