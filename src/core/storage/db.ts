import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import {
  repairForeignHomePaths,
  repairMovedTaskFolders,
  repairMovedTaskFoldersOffThread,
} from "../folderMove/taskFolders";
import type { FreeBytes } from "../homeMove/space";
import {
  addCardAfterMerge,
  addCardAnswerer,
  addCardContributions,
  addCardFiles,
  addCardLiveReads,
  clearInterimAnswers,
} from "./cardMigrations";
import { addOriginalCaptainText } from "./correctionMigrations";
import { addCrewResponses } from "./inboxMigrations";
import { limitLogFile, syncFoldsFully } from "./logFold";
import { migrateChanges } from "./migrateChanges";
import { addCardAppNote } from "./migration-steps/card-app-note";
import { addCardRowEndings } from "./migration-steps/card-row-endings";
import {
  addHousekeepingIndexes,
  addPluginKind,
  guardStableWriteAsks,
  MIGRATIONS,
} from "./migrations";
import { stampPlanChainTicks } from "./planChainTicks";
import { privateCopy } from "./privateCopy";
import { createQueryIndexes, markDeferredQueryIndexes } from "./queryIndexes";
import { moveReleaseWaitsToTags } from "./releaseWaitMigration";
import { cleanSavedAddresses, cleanSavedAddressesOffThread } from "./savedAddresses";
import {
  assertPersistedFormatsSupported,
  recordPersistedFormat,
  UnsupportedSavedDataError,
} from "./savedDataCompatibility";
import { fillTaskEventSetsNow, installTaskEventSets } from "./taskEventSets";
import { addTaskPin } from "./taskPinMigration";
import {
  migrateTaskDeliveryRecords,
  migrateTaskExecution,
  migrateTaskPolicies,
  migrateTaskReferences,
  retireReviewEdges,
} from "./taskRecordMigrations";
import { migrateTaskRecordRetirement } from "./taskRecordProjection";
import { REPETITION_TABLES } from "./taskRepetitionStore";
import { registerTaskSearch } from "./taskSelection";
import { pathFault, SavedDataCopyError } from "./temporaryFolder";
import {
  createViews,
  dropViews,
  migratePublishedViews,
  registerViewFunctions,
  viewsCurrent,
} from "./views";

/**
 * userData/firstmate.db: better-sqlite3 in WAL mode with forward-only
 * embedded migrations (docs/architecture.md section 7). Each migration runs
 * once, in order, inside a transaction. The ledger is migrations.ts; the
 * steps that need code live with their owners (taskRecordMigrations.ts,
 * inboxMigrations.ts, cardMigrations.ts), and the optional query indexes
 * in queryIndexes.ts. This file opens the database, refuses saved data it
 * does not know, and names the migrations upgrade fixtures stop at.
 */

export type AppDatabase = Database.Database;

/** The response migration's identity, including for exact predecessor-schema fixtures. */
export const CREW_RESPONSE_VERSION = MIGRATIONS.indexOf(addCrewResponses) + 1;

/** The shared-card migration's identity (INF-2225), for exact predecessor-schema fixtures. */
export const CARD_CONTRIBUTIONS_VERSION = MIGRATIONS.indexOf(addCardContributions) + 1;

/** The migration that cleared the answers interim lines kept (INF-2730). */
export const INTERIM_ANSWERS_VERSION = MIGRATIONS.indexOf(clearInterimAnswers) + 1;

/** The current database format, derived from the embedded migration ledger. */
export const DATABASE_VERSION = MIGRATIONS.length;
/** The entry an older build lacks, so it refuses saved write asks it would mishandle. */
export const STABLE_WRITE_ASKS_VERSION = MIGRATIONS.indexOf(guardStableWriteAsks) + 1;

/** Source captions introduced for new input only, never reconstructed from old text. */
export const CAPTAIN_TEXT_VERSION = MIGRATIONS.indexOf(addOriginalCaptainText) + 1;

/** The migration that made the change record (INF-1868 piece 1). */
export const CHANGES_VERSION = MIGRATIONS.indexOf(migrateChanges) + 1;

/** The migration that removed the host's review edges (INF-1876). */
export const REVIEW_EDGES_VERSION = MIGRATIONS.indexOf(retireReviewEdges) + 1;

/** The incremental completed-operation state (INF-1998). */
export const TOOL_REPETITION_VERSION = MIGRATIONS.indexOf(REPETITION_TABLES) + 1;

export const CARD_ANSWERER_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardAnswerer) + 1;
export const CARD_AFTER_MERGE_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardAfterMerge) + 1;
export const CARD_FILES_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardFiles) + 1;
export const CARD_LIVE_READS_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardLiveReads) + 1;
export const CARD_ROW_ENDINGS_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardRowEndings) + 1;
export const CARD_APP_NOTE_MIGRATION_VERSION = MIGRATIONS.indexOf(addCardAppNote) + 1;
export const PLUGIN_KIND_MIGRATION_VERSION = MIGRATIONS.indexOf(addPluginKind) + 1;

/** Named boundaries keep upgrade fixtures tied to their migration, not the newest release. */
export const HOUSEKEEPING_INDEXES_MIGRATION_VERSION =
  MIGRATIONS.indexOf(addHousekeepingIndexes) + 1;

/** The migration that moved each task's references out of its work shape (INF-1296 piece 2). */
export const TASK_REFERENCES_VERSION = MIGRATIONS.indexOf(migrateTaskReferences) + 1;

/** The migration that moved each task's running work to its own row (INF-1296 piece 3). */
export const TASK_EXECUTION_VERSION = MIGRATIONS.indexOf(migrateTaskExecution) + 1;

/** The migration that moved each task's policy inputs out of its work shape (INF-1296 piece 3). */
export const TASK_POLICIES_VERSION = MIGRATIONS.indexOf(migrateTaskPolicies) + 1;

/** The migration that moved each task's change evidence and permissions to their own rows (INF-1296 piece 4). */
export const TASK_DELIVERY_RECORDS_VERSION = MIGRATIONS.indexOf(migrateTaskDeliveryRecords) + 1;

export const TASK_RECORD_RETIREMENT_VERSION = MIGRATIONS.indexOf(migrateTaskRecordRetirement) + 1;

/** The migration that added when a task was pinned (INF-3127 piece 1). */
export const TASK_PIN_VERSION = MIGRATIONS.indexOf(addTaskPin) + 1;

/** The migration that moved saved release waits, holds and moments to tags (INF-7716 Part 3). */
export const RELEASE_WAITS_TO_TAGS_VERSION = MIGRATIONS.indexOf(moveReleaseWaitsToTags) + 1;

/** The migration that carried plan chains saved before the careful review ticks into the tick reading. */
export const PLAN_CHAIN_TICKS_VERSION = MIGRATIONS.indexOf(stampPlanChainTicks) + 1;

/** The migration that published the views: an open that reaches it ends with them built (`migrate`). */
const VIEWS_VERSION = MIGRATIONS.indexOf(migratePublishedViews) + 1;

/**
 * Read a SQLite file through a private, read-only copy of it and its WAL.
 * Even a readonly SQLite connection can create WAL/SHM sidecars, so
 * inspecting the copy is what keeps an inspection - and a refusal - from
 * changing even those files. The copy is a clone where the disk can make
 * one (`privateCopy`), so a large database costs milliseconds, not a full
 * read and write.
 *
 * The one place that tells a copy that could not be made from a verdict on
 * the data. A file this account cannot read, or a folder that cannot take the
 * copy, throws `SavedDataCopyError`; whatever else `read` throws, or the copy
 * fails to open with, is about the data and reaches the caller. The copy goes
 * in the temporary folder, or, where that cannot take it, in a folder beside
 * the database; the error names the temporary folder when neither can. The
 * copy is removed either way, and one that cannot be removed is left, since
 * that says nothing of the data.
 */
export function readDatabaseSnapshot<T>(path: string, read: (db: AppDatabase) => T): T {
  const files: string[] = [];
  for (const file of [path, `${path}-wal`]) {
    try {
      // Opened, not asked about: Windows answers a question about access without the file's access
      // list or another program's hold on it.
      closeSync(openSync(file, "r"));
      files.push(file);
    } catch (error) {
      // A database closed cleanly keeps no write-ahead log.
      if (file !== path && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new SavedDataCopyError(pathFault("file", file, error), { cause: error });
    }
  }
  try {
    return readCopyIn(tmpdir(), files, read);
  } catch (error) {
    if (!(error instanceof SavedDataCopyError)) throw error;
    try {
      return readCopyIn(dirname(path), files, read);
    } catch (again) {
      throw again instanceof SavedDataCopyError ? error : again;
    }
  }
}

function readCopyIn<T>(place: string, files: readonly string[], read: (db: AppDatabase) => T): T {
  let snapshot: string | undefined;
  let db: AppDatabase | undefined;
  try {
    const copy = (suffix: string) => join(snapshot as string, `snapshot.db${suffix}`);
    try {
      snapshot = mkdtempSync(join(place, "fm-saved-data-check-"));
      for (const [index, file] of files.entries()) {
        try {
          privateCopy(file, copy(index ? "-wal" : ""));
        } catch (error) {
          if (!refusedAccess(error)) throw error;
          throw new SavedDataCopyError(pathFault("file", file, error), { cause: error });
        }
      }
    } catch (error) {
      if (error instanceof SavedDataCopyError) throw error;
      throw new SavedDataCopyError(pathFault("folder", place, error), { cause: error });
    }
    try {
      db = new Database(copy(""), { readonly: true, fileMustExist: true });
      return read(db);
    } catch (error) {
      if (!cannotHoldCopy(error)) throw error;
      throw new SavedDataCopyError(pathFault("folder", place, error), { cause: error });
    }
  } finally {
    // Throwing here would replace the answer, and every caller reads a plain error as a verdict.
    try {
      db?.close();
      // Tried again because a scanner on Windows may still hold the copy.
      if (snapshot) rmSync(snapshot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.warn(`[storage] could not remove a private copy: ${(error as Error).message}`);
    }
  }
}

/**
 * A copy refused access, into a folder this account just made, was refused its source. Opening the
 * file first does not always show it: Node opens with Windows' backup semantics, which pass over the
 * access list for an account holding the backup privilege, as an administrator's may, and a copy does not.
 */
function refusedAccess(error: unknown): boolean {
  return ["EACCES", "EPERM", "EBUSY"].includes(String((error as NodeJS.ErrnoException).code));
}

/**
 * SQLite's codes for a folder with no room for the shared memory it makes beside a copy in WAL
 * mode. Every other code, a short read included, may come from the data, so it stays a verdict.
 */
function cannotHoldCopy(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === "SQLITE_FULL" || code === "SQLITE_CANTOPEN" || /^SQLITE_IOERR_SHM/.test(String(code))
  );
}

/**
 * Whether a database's recorded schema history is one this build knows:
 * no history with no tables is a fresh file; tables without history, or any
 * recorded version outside 1..known, is not. Every recorded migration must
 * be known, not just the newest row.
 */
export function schemaHistoryKnown(db: AppDatabase, known: number): boolean {
  const hasHistory = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!hasHistory) return !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table'").get();
  const rows = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
    version: number;
  }[];
  return rows.every(
    (row) => Number.isInteger(row.version) && row.version >= 1 && row.version <= known,
  );
}

/** Inspect before the first writable connection, including WAL setup and derived views. */
export function assertSavedDataCompatible(userDataDir: string): void {
  assertPersistedFormatsSupported(userDataDir);
  const path = join(userDataDir, "firstmate.db");
  // Startup owns the app's single-instance lock; no normal service writer is running.
  let known: boolean;
  try {
    known = readDatabaseSnapshot(path, (db) => schemaHistoryKnown(db, DATABASE_VERSION));
  } catch (error) {
    if (error instanceof SavedDataCopyError) {
      const { path: at, code } = error.fault;
      if (at === path && code === "ENOENT") return; // Nothing is saved yet.
      throw error;
    }
    // Unreadable/corrupt or unrecognized history is not permission to migrate.
    throw new UnsupportedSavedDataError("database");
  }
  if (!known) throw new UnsupportedSavedDataError("database");
}

export function openDatabase(userDataDir: string, throughVersion?: number): AppDatabase {
  assertSavedDataCompatible(userDataDir);
  return openCheckedDatabase(userDataDir, throughVersion);
}

export type OpenDatabaseOptions = {
  /**
   * Skip creating or rebuilding optional query indexes during open, leaving
   * them for `schedulePendingQueryIndexes` after the core starts running
   * (INF-9443, INF-9464).
   */
  deferQueryIndexes?: boolean;
  /** Leave the repairs that read the whole record to `openDatabaseForStart`, which makes them off this thread. */
  deferRepairs?: boolean;
};

/**
 * Open a folder whose saved data this start has already checked with
 * `assertSavedDataCompatible`, with nothing written to it since: the first
 * mate's start checks before anything else and opens later, so it reads
 * the database's history once, not twice.
 */
export function openCheckedDatabase(
  userDataDir: string,
  throughVersion?: number,
  options?: OpenDatabaseOptions,
): AppDatabase {
  mkdirSync(userDataDir, { recursive: true });
  const db = new Database(join(userDataDir, "firstmate.db"));
  db.pragma("journal_mode = WAL");
  limitLogFile(db);
  syncFoldsFully(db);
  db.pragma("foreign_keys = ON");
  // Keep hot housekeeping pages in SQLite instead of repeatedly copying
  // them through the small default cache. Negative units are KiB (128 MiB),
  // an advisory cache target, not a preallocation or a bound on the database.
  // 128 MiB keeps a busy minute's pages after macOS drops them from its file
  // cache under memory pressure; 32 and 64 MiB reread several times more from
  // disk then, and larger sizes saved no more reads.
  db.pragma("cache_size = -131072");
  registerViewFunctions(db);
  registerTaskSearch(db);
  migrate(db, throughVersion, options?.deferQueryIndexes === true);
  // A nested write's statement journal stays in memory: past 64 KiB SQLite
  // otherwise makes a temporary file for it inside the write and closes it in the commit; macOS can block this thread
  // during both operations. The statement journal is not used for crash recovery. Set after the
  // migrations, whose large sorts may still spill to disk, and before any
  // temporary trigger or view, which changing this setting drops.
  // i18n-exempt: SQL, never shown to a person
  db.pragma("temp_store = MEMORY");
  // A home that already moved still names the older folder on a task held
  // elsewhere. Each move is repaired once, and a folder with no move record
  // is left alone (folderMove/taskFolders.ts).
  if (!options?.deferRepairs) repairMovedTaskFolders(userDataDir, db);
  // A home moved from another kind of computer before the arrive read its paths in their own
  // form still names the old data folder (#1550). Idempotent (folderMove/taskFolders.ts).
  repairForeignHomePaths(userDataDir, db);
  if (!options?.deferRepairs) cleanSavedAddresses(db);
  recordPersistedFormat(userDataDir);
  return db;
}

/**
 * `openCheckedDatabase` for the first mate's start, whose window and phone
 * wait on this thread: the optional query indexes are built once the core
 * runs, and a moved home's task folders and the record's saved addresses are
 * repaired on the database thread, before the caller can read a task. `free`
 * reads the room on a disk, unless a test stands in one of known room.
 */
export async function openDatabaseForStart(
  userDataDir: string,
  free?: FreeBytes,
): Promise<AppDatabase> {
  const db = openCheckedDatabase(userDataDir, undefined, {
    deferQueryIndexes: true,
    deferRepairs: true,
  });
  await repairMovedTaskFoldersOffThread(userDataDir, db);
  await cleanSavedAddressesOffThread(db, free);
  return db;
}

export function openInMemoryDatabase(throughVersion?: number): AppDatabase {
  const db = new Database(":memory:");
  registerViewFunctions(db);
  registerTaskSearch(db);
  migrate(db, throughVersion);
  return db;
}

function migrate(db: AppDatabase, throughVersion?: number, deferQueryIndexes = false): void {
  const through = throughVersion ?? DATABASE_VERSION;
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)");
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (row) => row.version,
    ),
  );
  const fresh = applied.size === 0;
  let viewsDropped = false;
  MIGRATIONS.forEach((migration, index) => {
    const version = index + 1;
    if (version > through) return;
    if (applied.has(version)) return;
    const run = db.transaction(() => {
      // A view pins the columns it reads, so later migrations run with the
      // views gone. The first pending one drops them, in its own transaction
      // so its failure keeps them; rebuilding between migrations would cost
      // migrations times views (INF-18909).
      if (version > VIEWS_VERSION && !viewsDropped) {
        dropViews(db);
        viewsDropped = true;
      }
      if (typeof migration === "string") db.exec(migration);
      else migration(db, fresh);
      db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
    });
    run();
  });
  if (through === DATABASE_VERSION) {
    installTaskEventSets(db);
    if (deferQueryIndexes && !fresh) markDeferredQueryIndexes(db);
    else {
      createQueryIndexes(db);
      fillTaskEventSetsNow(db);
    }
  }
  // The one place the views are built, on every open: a quit between
  // two migrations leaves none, and an edit to views.ts has no migration of
  // its own. The views are derived, so a drift is re-created, never altered.
  if (through >= VIEWS_VERSION && !viewsCurrent(db)) db.transaction(() => createViews(db))();
}
