import { dirname } from "node:path";
import { withoutSignIn } from "@shared/forge";
import type Database from "better-sqlite3";
import { type FreeBytes, statfsFree } from "../homeMove/space";
import { escapeCardText } from "../orchestrator/cardText";
import { type SqliteStatement, sqliteThread } from "./sqliteThread";
import { markTaskSearchForRemake } from "./taskSearchFile";

/**
 * A saved project's address holds no sign-in (`withoutSignIn`), and neither
 * does anything the record says about it: a story's destination, an approval,
 * a card or a brief names the same place as its project, letter for letter.
 * Each open checks the project rows and the app's own project cards, which
 * costs a few rows, and only when an address there holds a sign-in rewrites it
 * wherever the record's text has it (docs/saved-data/project-addresses.md).
 */

/**
 * The settings row that says the record's file still has to be written anew
 * from its cleaned rows, since the bytes of a row rewritten or removed, by
 * the clean-up or long before it, stay in the file. It is saved with the
 * clean-up, so a start that stops in between leaves the file to the next.
 */
const FILE_DUE = "saved-addresses-file-due";

/** A text to find and the text that takes its place. */
type Rewrite = readonly [from: string, to: string];

/** The addresses with a sign-in the record names as a project's: its rows', and its open or past setup and address cards'. */
function addressesWithSignIn(db: Database.Database): string[] {
  const found = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && withoutSignIn(value) !== value) found.add(value);
  };
  const read = (table: string, column: string, rows = "1") =>
    // A database opened through an older version may not have the column yet.
    // i18n-exempt: SQL, never shown to a person
    db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column)
      ? db
          // i18n-exempt: SQL, never shown to a person
          .prepare(`SELECT ${column} FROM ${table} WHERE ${rows} AND ${column} LIKE '%://%@%'`)
          .pluck()
          .all()
      : [];
  for (const origin of read("repos", "origin")) add(origin);
  for (const origin of read("forge_backfill", "origin")) add(origin);
  // i18n-exempt: SQL, never shown to a person
  const projectCards = "id >= 'card-project-' AND id < 'card-project.'";
  for (const actions of read("cards", "actions_json", projectCards))
    eachOrigin(parsed(actions), add);
  return [...found];
}

/** Every `origin` a saved value holds; a button's argument is JSON of its own inside a string. */
function eachOrigin(value: unknown, add: (origin: unknown) => void): void {
  if (typeof value === "string") {
    if (value.startsWith("{")) eachOrigin(parsed(value), add);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, held] of Object.entries(value)) {
    if (key === "origin") add(held);
    eachOrigin(held, add);
  }
}

function parsed(text: unknown): unknown {
  try {
    return typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

/** An address up to its host, before and after: a saved text may name no more of it, or be cut short anywhere past it. */
function upToHost(address: string): Rewrite {
  const kept = withoutSignIn(address);
  const start = /^.*?:\/\/(?:[^/?#]*@)?/s.exec(kept)?.[0] ?? "";
  const rest = kept.slice(start.length);
  return address.endsWith(rest)
    ? [address.slice(0, address.length - rest.length), start]
    : [address, kept];
}

/** The spellings one text takes in the record: as it is, in a card's markup, and in JSON up to three deep. */
function spellings([from, to]: Rewrite): Rewrite[] {
  const all = new Map<string, string>();
  for (const spell of [(text: string) => text, escapeCardText]) {
    let pair: Rewrite = [spell(from), spell(to)];
    for (let depth = 0; depth <= 3; depth++) {
      all.set(...pair);
      pair = [inJson(pair[0]), inJson(pair[1])];
    }
  }
  return [...all];
}

const inJson = (text: string) => JSON.stringify(text).slice(1, -1);

/**
 * The statements that clean the record, or none when no address in it holds a
 * sign-in. The word index beside the record is marked first, so a start that
 * stops in between finds both still to do.
 */
function cleaning(db: Database.Database): SqliteStatement[] {
  const rewrites = addressesWithSignIn(db)
    .flatMap((address) => spellings(upToHost(address)))
    // A longer text may hold a shorter one, which would leave part of it behind.
    .sort((a, b) => b[0].length - a[0].length);
  if (rewrites.length === 0) return [];
  markTaskSearchForRemake(db);
  const columns = db
    .prepare(
      // i18n-exempt: SQL, never shown to a person
      `SELECT held.name AS "table", col.name AS "column"
       FROM pragma_table_list AS held JOIN pragma_table_xinfo(held.name) AS col
       WHERE held.schema = 'main' AND held.type = 'table' AND held.name NOT LIKE 'sqlite_%'
         AND col.type = 'TEXT' AND col.hidden = 0`,
    )
    .all() as { table: string; column: string }[];
  const byTable = new Map<string, string[]>();
  for (const { table, column } of columns)
    byTable.set(table, [...(byTable.get(table) ?? []), `"${column}"`]);
  return [
    ...rewrites.flatMap(([from, to]) =>
      [...byTable].map(([table, names]): SqliteStatement => {
        return [
          // Two keys that differ only by the sign-in name one thing, so the row kept is the one rewritten.
          // i18n-exempt: SQL, never shown to a person
          `UPDATE OR REPLACE "${table}" SET ${names.map((name) => `${name} = replace(${name}, ?, ?)`).join(", ")}
         WHERE ${names.map((name) => `instr(${name}, ?)`).join(" OR ")}`,
          ...names.flatMap(() => [from, to]),
          ...names.map(() => from),
        ];
      }),
    ),
    // i18n-exempt: SQL, never shown to a person
    ["INSERT OR REPLACE INTO settings (key, value) VALUES (?, 'true')", FILE_DUE],
  ];
}

/** Cleans the record's rows on the calling thread, and leaves writing its file anew to the next start. */
export function cleanSavedAddresses(db: Database.Database): void {
  const statements = cleaning(db);
  if (statements.length === 0) return;
  db.transaction(() => {
    for (const [sql, ...params] of statements) db.prepare(sql).run(...params);
  })();
}

/**
 * Cleans the record on the database thread, for a start: it reads every row
 * once for each sign-in found, then writes the file anew. Nothing may read a
 * project until it answers. A thread that fails keeps none of the rows'
 * rewrite, and they are then cleaned here. A disk short of room keeps the old
 * file until a later start: `free` reads that room.
 */
export async function cleanSavedAddressesOffThread(
  db: Database.Database,
  free: FreeBytes = statfsFree,
): Promise<void> {
  const statements = cleaning(db);
  const thread = sqliteThread();
  if (statements.length > 0) {
    try {
      const handle = await thread.open(db.name, "");
      try {
        await thread.write(handle, statements);
      } finally {
        await thread.close(handle);
      }
    } catch (error) {
      // i18n-exempt: a log line, never shown to a person
      console.warn(`[start] saved addresses are cleaned on the main thread: ${String(error)}`);
      cleanSavedAddresses(db);
    }
  }
  // i18n-exempt: SQL, never shown to a person
  if (!db.prepare("SELECT 1 FROM settings WHERE key = ?").get(FILE_DUE)) return;
  try {
    const bytes =
      Number(db.pragma("page_count", { simple: true })) *
      Number(db.pragma("page_size", { simple: true }));
    // A log that filled the disk would keep that length, and leave the app no room, until it starts over.
    if (free(dirname(db.name)) < 2 * bytes) throw new Error("its disk is short of room");
    await thread.writeAnew(db.name);
    // i18n-exempt: SQL, never shown to a person
    db.prepare("DELETE FROM settings WHERE key = ?").run(FILE_DUE);
  } catch (error) {
    // i18n-exempt: a log line, never shown to a person
    console.warn(`[start] the record's file is written anew at the next start: ${String(error)}`);
  }
}
