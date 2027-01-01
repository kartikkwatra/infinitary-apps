import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { ProjectSetups } from "../workspace/projectSetups";
import { seedProject } from "../workspace/seedProject";
import { CardStore } from "./cardStore";
import { openDatabase, openDatabaseForStart, openInMemoryDatabase } from "./db";
import { cleanSavedAddresses } from "./savedAddresses";
import { sqliteThread } from "./sqliteThread";
import { openTaskSearchIndex } from "./taskSearchIndex";

/**
 * The record's own words about where a project lives
 * (docs/saved-data/project-addresses.md):
 *   Once the record opens, no text in it holds the sign-in of a project's
 *   address, and each text still says the rest of what it said.
 * Source: INF-23793's ask.
 * Bounded: every text column of every table the record has, by the way each
 * address can be spelled there, for every form of sign-in below.
 */

const KEY = "made-up-key";
/** Each address with a sign-in, and as the record keeps it. */
const ADDRESSES: [saved: string, kept: string][] = [
  [`https://sam:${KEY}@git.example.com/bakery/site.git`, "https://git.example.com/bakery/site.git"],
  // The same place under a longer key, and a longer address under the same key.
  [
    `https://sam:${KEY}2@git.example.com/bakery/site.git`,
    "https://git.example.com/bakery/site.git",
  ],
  [`https://sam:${KEY}@git.example.com/bakery/shop.git`, "https://git.example.com/bakery/shop.git"],
  // A token alone as the user name.
  [`https://${KEY}@code.example.com/bakery/site.git`, "https://code.example.com/bakery/site.git"],
  [`http://it's"${KEY}"&<b>@git.example.com:8443/site`, "http://git.example.com:8443/site"],
  // A password that reads as the end of the first address above.
  [
    `https://sam:${KEY}@git.example.com@code.example.com/bakery/shop.git`,
    "https://code.example.com/bakery/shop.git",
  ],
  [
    `ssh://git:${KEY}@git.example.com:22/~sam/site.git`,
    "ssh://git@git.example.com:22/~sam/site.git",
  ],
];

const inJson = (value: unknown) => JSON.stringify(value);
/** As a card's markup holds a text (`escapeCardText`), typed here. */
const inMarkup = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** An address up to its host, as git names it when it asks for a password. */
const host = (address: string) => address.split("/").slice(0, 3).join("/");

/** One saved text that names each address in every spelling a column may hold, down to JSON `deepest` deep. */
function saying(which: 0 | 1, deepest = 3): string {
  return ADDRESSES.flatMap((pair) => {
    const address = pair[which];
    const card = `<span class="inf-mono">${inMarkup(address)}</span>`;
    const offer = inJson(`{"kind":"clone","origin":${inJson(address)}}`);
    return [
      `Its address is ${address}.`,
      `fatal: could not read Password for '${host(address)}': terminal prompts disabled`,
      // A line the app shortened, cut inside the host.
      `git clone ${host(address).slice(0, -4)}…`,
      `{"origin":${inJson(address)}}`,
      `{"arg":${offer}}`,
      ...(deepest === 3 ? [inJson(`{"arg":${offer}}`)] : []),
      card,
      inJson(card),
      inJson(inJson(card)),
    ];
  }).join("\n");
}

type Column = { table: string; column: string; type: string };

function columnsOf(db: Database.Database): Map<string, Column[]> {
  const rows = db
    .prepare(
      `SELECT held.name AS "table", col.name AS "column", upper(col.type) AS type
       FROM pragma_table_list AS held JOIN pragma_table_xinfo(held.name) AS col
       WHERE held.schema = 'main' AND held.type = 'table' AND held.name NOT LIKE 'sqlite_%'
         AND col.hidden = 0 ORDER BY held.name, col.cid`,
    )
    .all() as Column[];
  const tables = new Map<string, Column[]>();
  for (const row of rows) tables.set(row.table, [...(tables.get(row.table) ?? []), row]);
  return tables;
}

/** Every row of every table, as text. */
function everything(db: Database.Database): string {
  return JSON.stringify(
    [...columnsOf(db).keys()].map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]),
  );
}

/** Puts `origin` on a project's row as given, past the writer that takes a sign-in out. */
const putOrigin = (db: Database.Database, id: string, origin: string) =>
  db.prepare("UPDATE repos SET origin = ? WHERE id = ?").run(origin, id);

function seedProjects(db: Database.Database): void {
  for (const [n, [saved, kept]] of ADDRESSES.entries()) {
    seedProject(db, { id: `p${n}`, name: `site-${n}`, path: `/work/site-${n}`, origin: kept });
    putOrigin(db, `p${n}`, saved);
  }
}

const originsOf = (db: Database.Database) =>
  db.prepare("SELECT origin FROM repos WHERE id LIKE 'p%' ORDER BY id").pluck().all();

const KEPT = ADDRESSES.map(([, kept]) => kept);

afterEach(() => vi.restoreAllMocks());

it("is written without one for a new project", () => {
  const db = openInMemoryDatabase();
  for (const [n, [saved]] of ADDRESSES.entries())
    seedProject(db, { id: `p${n}`, name: `site-${n}`, path: `/work/site-${n}`, origin: saved });
  expect(originsOf(db)).toEqual(KEPT);
  db.close();
});

describe("a record that names a project's address with a sign-in", () => {
  it("holds none in any text column of any table, whatever way it was spelled", () => {
    const db = openInMemoryDatabase();
    // The rows only need to hold text, so none names a real row elsewhere.
    db.pragma("foreign_keys = OFF");
    db.pragma("ignore_check_constraints = ON");
    seedProjects(db);
    const held: { table: string; column: string; kept: string }[] = [];
    let row = 1_000;
    for (const [table, columns] of columnsOf(db)) {
      row += 1;
      const insert = db.prepare(
        `INSERT INTO "${table}" (${columns.map(({ column }) => `"${column}"`).join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
      );
      const save = (text: (column: string, which: 0 | 1) => string) => {
        const texts: typeof held = [];
        insert.run(
          ...columns.map(({ column, type }) => {
            if (type !== "TEXT") return type === "BLOB" ? Buffer.from([row]) : row;
            // These two columns hold an address alone.
            if (column === "origin" && (table === "repos" || table === "forge_backfill"))
              return ADDRESSES[0]?.[0];
            texts.push({ table, column, kept: text(column, 1) });
            return text(column, 0);
          }),
        );
        held.push(...texts);
      };
      try {
        save((column, which) => `${table}.${column}\n${saying(which)}`);
      } catch (error) {
        // An index reads into this table's JSON, so its columns hold JSON only.
        expect(String(error)).toContain("malformed JSON");
        save((column, which) => inJson({ [`${table}.${column}`]: saying(which, 2) }));
      }
    }
    expect(held.length).toBeGreaterThan(100);

    cleanSavedAddresses(db);

    for (const { table, column, kept } of held)
      expect(
        db.prepare(`SELECT 1 FROM "${table}" WHERE "${column}" = ?`).pluck().get(kept),
        `${table}.${column}`,
      ).toBe(1);
    expect(everything(db)).not.toContain(KEY);
    expect(originsOf(db)).toEqual(KEPT);
    db.close();
  });

  it("holds none that only a project's setup card names, and the card still offers its project", async () => {
    const db = openInMemoryDatabase();
    const cards = new CardStore(db);
    const setups = new ProjectSetups({
      repos: {
        check: async () => ({ name: "site", origin: kept, host: null, startsGit: false }),
        batchesOffered: () => false,
        list: () => [],
      },
      devices: () => [],
      raiseCard: (card) =>
        cards.upsert({ ...card, author: "host", priority: 1, status: "ready", createdAt: 1 }),
      tell: () => undefined,
      broadcast: () => undefined,
      home: scratchDir("infinitary-saved-address-home-"),
    });
    const [saved, kept] = ADDRESSES[4] as [string, string];
    await setups.propose({ kind: "clone", origin: kept });
    const raised = db.prepare("SELECT * FROM cards").all();
    // The same card with the sign-in, in its markup and in its button's own JSON.
    const deep = (address: string) => inJson(inJson(address)).slice(3, -3);
    db.prepare(
      "UPDATE cards SET body = replace(body, ?, ?), actions_json = replace(actions_json, ?, ?)",
    ).run(inMarkup(kept), inMarkup(saved), deep(kept), deep(saved));
    expect(everything(db).split("made-up-key").length).toBeGreaterThan(2);

    cleanSavedAddresses(db);

    expect(db.prepare("SELECT * FROM cards").all()).toEqual(raised);
    db.close();
  });

  it("keeps the newest of two rows whose keys differ only by the sign-in", () => {
    const db = openInMemoryDatabase();
    seedProjects(db);
    const [saved, kept] = ADDRESSES[0] as [string, string];
    const save = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
    save.run(`fetched ${kept}`, "before");
    save.run(`fetched ${saved}`, "after");

    cleanSavedAddresses(db);

    expect(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'fetched%'").all()).toEqual([
      { key: `fetched ${kept}`, value: "after" },
    ]);
    db.close();
  });

  it("leaves a record with no sign-in as it is", () => {
    const db = openInMemoryDatabase();
    for (const [n, [, kept]] of ADDRESSES.entries())
      seedProject(db, { id: `p${n}`, name: `site-${n}`, path: `/work/site-${n}`, origin: kept });
    const before = db.pragma("data_version", { simple: true });
    const text = everything(db);
    const changes = db.prepare("SELECT total_changes()").pluck();
    const made = changes.get();
    cleanSavedAddresses(db);
    expect(changes.get()).toBe(made);
    expect(db.pragma("data_version", { simple: true })).toBe(before);
    expect(everything(db)).toBe(text);
    db.close();
  });
});

/**
 * A home whose projects' addresses, and a repair's brief that quotes one, hold
 * a sign-in. A conversation quotes them so often that its cleaned text takes
 * fewer of the file's pages, and the bytes it frees show too. Rows that named
 * an address were rewritten or removed since, as a used record's are, and the
 * file keeps the bytes that freed.
 */
function homeWithSignIns(): string {
  const home = scratchDir("infinitary-saved-address-");
  const db = openDatabase(home);
  seedProjects(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('quoted', ?)").run(saying(0).repeat(20));
  const past = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
  for (let n = 0; n < 60; n++) past.run(`past-${n}`, `Cloned from ${ADDRESSES[0]?.[0]}, ${n}.`);
  for (let n = 0; n < 40; n++) past.run(`past-${n}`, "Cloned.");
  db.exec("DELETE FROM settings WHERE key LIKE 'past-2%' OR key LIKE 'past-5%'");
  const tasks = new TaskService({ db });
  seedTask(tasks, {
    id: "repair",
    title: "Bring back a project's folder",
    goal: `Clone it again from ${ADDRESSES[0]?.[0]}.`,
    status: "idle",
  });
  db.close();
  return home;
}

const readHome = (db: Database.Database) => ({
  origins: originsOf(db),
  goal: new TaskService({ db }).get("repair")?.goal,
});

const CLEAN = { origins: KEPT, goal: `Clone it again from ${KEPT[0]}.` };

/** The bytes of the home's database files, once it is closed; compared as a yes or no, since a failure would print them all. */
const bytesOf = (home: string) =>
  readdirSync(home)
    .filter((file) => /\.db/.test(file))
    .map((file) => readFileSync(join(home, file), "latin1"))
    .join("");

describe("opening a record that names a project's address with a sign-in", () => {
  it("cleans it before anything reads a project, and the next start leaves none in its file", async () => {
    const home = homeWithSignIns();
    expect(bytesOf(home).includes(KEY)).toBe(true);
    const db = openDatabase(home);
    expect(readHome(db)).toEqual(CLEAN);
    db.close();
    (await openDatabaseForStart(home)).close();
    expect(bytesOf(home).includes(KEY)).toBe(false);
  });

  // INF-17565: a start holds the main thread under 50 ms at a time while it opens the record.
  it("cleans it on the database thread at a start, once", async () => {
    const home = homeWithSignIns();
    const write = vi.spyOn(sqliteThread(), "write");
    const writeAnew = vi.spyOn(sqliteThread(), "writeAnew");
    for (const writes of [1, 1]) {
      const db = await openDatabaseForStart(home);
      expect(readHome(db)).toEqual(CLEAN);
      // While the app has it open, its log is one of the files.
      expect(bytesOf(home).includes(KEY)).toBe(false);
      db.close();
      expect(write).toHaveBeenCalledTimes(writes);
      expect(writeAnew).toHaveBeenCalledTimes(writes);
      // A write the thread refused is made good on the main thread, which cleans the record too.
      expect(write).toHaveResolvedTimes(writes);
    }
    expect(bytesOf(home).includes(KEY)).toBe(false);
  });

  it("makes the word index again, so its file holds no word of the sign-in", async () => {
    const home = homeWithSignIns();
    // The index holds each word less its English ending and the letters it shares with the word before it.
    const words = () => readFileSync(join(home, "task-search.db"), "latin1");
    const token = "zqxmadeuptoken59";
    const indexed = (db: Database.Database) => {
      const index = openTaskSearchIndex(db, { remake: true });
      while (index?.step()) {}
    };
    const old = openDatabase(home);
    const address = `https://${token}@git.example.com/bakery/site.git`;
    putOrigin(old, "p0", address);
    seedTask(new TaskService({ db: old }), {
      id: "again",
      title: "Bring back the project's folder again",
      goal: `Clone it again from ${address}.`,
      status: "idle",
    });
    indexed(old);
    old.close();
    expect(words().includes(token.slice(3))).toBe(true);

    const db = await openDatabaseForStart(home);
    indexed(db);
    const found = db.prepare("SELECT count(*) FROM words.task_search WHERE task_search MATCH ?");
    expect(found.pluck().get("bakery")).toBe(2);
    db.close();
    expect(words().includes(token.slice(3))).toBe(false);
  });

  it.each([
    ["a disk with room for it once but not twice", 1.5, undefined],
    ["a write that failed", 3, "disk I/O error"],
  ])("leaves none in its file at the next start after %s", async (_why, times, failure) => {
    const home = homeWithSignIns();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    if (failure) vi.spyOn(sqliteThread(), "writeAnew").mockRejectedValueOnce(new Error(failure));
    const keepsKey = async (copies: number) => {
      const room = () => copies * statSync(join(home, "firstmate.db")).size;
      const db = await openDatabaseForStart(home, room);
      expect(readHome(db)).toEqual(CLEAN);
      db.close();
      return bytesOf(home).includes(KEY);
    };
    expect(await keepsKey(times)).toBe(true);
    expect(await keepsKey(3)).toBe(false);
  });

  it("cleans it at a start whose database thread fails", async () => {
    const home = homeWithSignIns();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(sqliteThread(), "write").mockRejectedValue(new Error("the database thread stopped"));
    const db = await openDatabaseForStart(home);
    expect(readHome(db)).toEqual(CLEAN);
    db.close();
    expect(bytesOf(home).includes(KEY)).toBe(false);
  });
});
