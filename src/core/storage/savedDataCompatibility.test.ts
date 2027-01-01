import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordNewerMigration } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  assertSavedDataCompatible,
  openDatabase,
  openInMemoryDatabase,
  readDatabaseSnapshot,
} from "./db";
import { UnsupportedSavedDataError } from "./savedDataCompatibility";
import { SavedDataCopyError } from "./temporaryFolder";

function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => [name, readFileSync(join(dir, name)).toString("base64")]),
  );
}

describe("saved-data compatibility before writable initialization", () => {
  it("opens fresh, current and supported older databases", () => {
    const current = openInMemoryDatabase();
    const expected = current.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get();
    current.close();
    for (const through of [undefined, 1, 40]) {
      const dir = scratchDir("fm-compat-supported-");
      openDatabase(dir, through).close();
      const db = openDatabase(dir);
      expect(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual(expected);
      db.close();
      expect(JSON.parse(readFileSync(join(dir, "saved-data-format.json"), "utf8"))).toEqual({
        schemaVersion: 1,
        revision: 1,
      });
    }
  });

  it("refuses future migrations without altering database, views or saved files", () => {
    const dir = scratchDir("fm-compat-future-");
    const db = openDatabase(dir);
    recordNewerMigration(db);
    db.close();
    writeFileSync(join(dir, "saved-conversation.jsonl"), "protected notes\n");
    const before = snapshot(dir);
    expect(() => openDatabase(dir)).toThrow(UnsupportedSavedDataError);
    expect(snapshot(dir)).toEqual(before);
  });

  it("sees a future migration committed only in WAL without changing the source sidecars", () => {
    const dir = scratchDir("fm-compat-wal-");
    const db = openDatabase(dir);
    try {
      db.pragma("wal_autocheckpoint = 0");
      recordNewerMigration(db);
      const before = snapshot(dir);
      expect(() => assertSavedDataCompatible(dir)).toThrow(UnsupportedSavedDataError);
      expect(snapshot(dir)).toEqual(before);
    } finally {
      db.close();
    }
  });

  it.each([
    "{",
    '{"schemaVersion":1,"revision":2}',
    '{"schemaVersion":2,"revision":1}',
    '{"schemaVersion":1,"revision":1,"unknown":true}',
  ])("refuses unsupported format %s without writing", (format) => {
    const dir = scratchDir("fm-compat-format-");
    openDatabase(dir).close();
    writeFileSync(join(dir, "saved-data-format.json"), format);
    const before = snapshot(dir);
    expect(() => openDatabase(dir)).toThrow(UnsupportedSavedDataError);
    expect(snapshot(dir)).toEqual(before);
  });

  it("does not guess a database with unknown tables or invalid migration history", () => {
    const dir = scratchDir("fm-compat-unknown-");
    const db = new Database(join(dir, "firstmate.db"));
    db.exec("CREATE TABLE unknown_data (value TEXT)");
    db.close();
    expect(() => assertSavedDataCompatible(dir)).toThrow(UnsupportedSavedDataError);
    const known = scratchDir("fm-compat-gap-");
    const old = openDatabase(known);
    old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(0);
    old.close();
    expect(() => assertSavedDataCompatible(known)).toThrow(UnsupportedSavedDataError);
  });
});

/**
 * INF-19546 points 1 and 2, for outside issue #2897: only a verdict on the data itself reads as
 * unsupported, and a copy that could not be made neither reads as one nor lets the check pass.
 * Every pairing of what is saved, where the copy can go and whether the file can be read.
 */
describe.runIf(process.getuid?.() !== 0)("a private copy that cannot be made", () => {
  afterEach(() => vi.unstubAllEnvs());

  const SAVED = ["healthy", "newer", "damaged"] as const;
  const TEMP = ["works", "missing", "unwritable", "a file"] as const;
  const BESIDE = ["works", "unwritable"] as const;
  const FILE = ["readable", "unreadable", "log unreadable"] as const;
  const cases = SAVED.flatMap((saved) =>
    TEMP.flatMap((temp) =>
      BESIDE.flatMap((beside) => FILE.map((file) => ({ saved, temp, beside, file }))),
    ),
  );

  function folder(saved: (typeof SAVED)[number]): string {
    const dir = scratchDir("fm-copy-");
    const db = openDatabase(dir);
    if (saved === "newer") recordNewerMigration(db);
    db.close();
    const path = join(dir, "firstmate.db");
    if (saved === "damaged") writeFileSync(path, readFileSync(path).fill(0x5a, 0, 4096));
    return dir;
  }

  it.each(cases)("$saved work, temporary folder $temp, data folder $beside, $file", (at) => {
    const dir = folder(at.saved);
    const path = join(dir, "firstmate.db");
    const locked =
      at.file === "unreadable" ? path : at.file === "log unreadable" ? `${path}-wal` : null;
    if (locked === `${path}-wal`) writeFileSync(locked, "");
    const before = snapshot(dir);
    const temp = join(scratchDir("fm-copy-temp-"), "temp");
    if (at.temp === "works") mkdirSync(temp);
    if (at.temp === "unwritable") mkdirSync(temp, { mode: 0o555 });
    if (at.temp === "a file") writeFileSync(temp, "");
    vi.stubEnv("TMPDIR", temp);
    if (locked) chmodSync(locked, 0o000);
    if (at.beside === "unwritable") chmodSync(dir, 0o555);

    let thrown: unknown = null;
    try {
      assertSavedDataCompatible(dir);
    } catch (error) {
      thrown = error;
    }
    chmodSync(dir, 0o755);
    if (locked) chmodSync(locked, 0o600);

    if (locked) {
      expect(thrown).toBeInstanceOf(SavedDataCopyError);
      expect((thrown as SavedDataCopyError).fault).toMatchObject({ kind: "file", path: locked });
    } else if (at.temp !== "works" && at.beside !== "works") {
      expect(thrown).toBeInstanceOf(SavedDataCopyError);
      expect((thrown as SavedDataCopyError).fault).toMatchObject({ kind: "folder", path: temp });
    } else if (at.saved === "healthy") expect(thrown).toBeNull();
    else expect(thrown).toBeInstanceOf(UnsupportedSavedDataError);
    expect(snapshot(dir)).toEqual(before);
    if (at.temp === "works") expect(readdirSync(temp)).toEqual([]);
  });

  // INF-19546 point 2: an answer already read stands when the copy cannot be removed after it.
  it("keeps the answer it read when the copy cannot be removed", () => {
    const path = join(folder("healthy"), "firstmate.db");
    const temp = scratchDir("fm-copy-temp-");
    vi.stubEnv("TMPDIR", temp);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let copy = "";
    try {
      const tasks = readDatabaseSnapshot(path, (db) => {
        const count = db.prepare("SELECT count(*) AS n FROM tasks").get();
        copy = dirname(db.name);
        chmodSync(copy, 0o555);
        return count;
      });
      expect(tasks).toEqual({ n: 0 });
      expect(readdirSync(copy)).toContain("snapshot.db");
    } finally {
      if (copy) chmodSync(copy, 0o755);
      vi.restoreAllMocks();
    }
  });
});
