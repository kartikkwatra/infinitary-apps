import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  type ReadStream,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { CREW_SIGN_IN } from "../antigravity/antigravityHomes";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { DATABASE_SIDECARS, SQLITE_HEADER } from "../files/heldTogether";
import { TASK_SEARCH_FILE } from "../paths";
import { removeTreeSync } from "../removeWhole";
import { KEPT_INDEX_DIR, KEPT_LEFTOVERS_FILE } from "../tasks/leftBehind";
import { STOPS_FILE_NAME } from "../tasks/taskStops";

/** The old home's staging folder for a move, with its mark; set aside with the record once answered. */
export const HOME_MOVING = "home-moving";

/**
 * The folder in the work folder where a move's files wait until it arrives,
 * and its arrival is kept after; a removal takes it (`cleanUp`).
 */
export const HOME_ARRIVING_DIR = "home-arriving";

/** The record in a move's folder of `HOME_ARRIVING_DIR`, laid out as the data folder it came from. */
export const ARRIVING_FILES = "files";

/**
 * The home's record of kept jobs (`KeptJobs`), which a copy carries only to
 * a computer that lists `standby-kept-jobs` (`StandbyStream`).
 */
export const KEPT_JOBS_RECORD = "kept/jobs.json";

/**
 * The record a home move carries (docs/devices.md, "Moving the first
 * mate"): the first mate's own data - its database and knowledge, the
 * crew's conversations, cards, evidence and kept answers, integrations'
 * settings, plugins, the personal workspace and the files its panels kept
 * (a panel's store names them), the first mate's and the
 * supervision's conversations, attachments, the record of kept jobs - and
 * the home's identity and device list, so every device trusts the new home
 * with no new link.
 *
 * What belongs to the computer stays: sign-ins (`auth/`, `accounts/`,
 * `forges/`, `web-sign-ins/`), working copies and project folders, caches,
 * doors, locks, logs, the computer's own SSH key and the hosts it checked,
 * where devices last reached it, Secrets (sealed by this computer's own
 * keychain), and the browser's own files. Only the copy of the Secrets sealed
 * to each confirmed computer's own lock goes, with the list of those locks
 * (docs/devices.md, "Secrets on a computer that keeps a copy").
 */
export const RECORD_ROOTS = [
  "firstmate.db",
  "saved-data-format.json",
  "knowledge",
  "crewmates",
  "integrations",
  "private-sites.json",
  "plugins",
  "hooks",
  "fleet/personal",
  "panel-files",
  "firstmate",
  "supervision",
  "overflow",
  "attachments",
  "devices/home-key.pem",
  "devices/home-cert.pem",
  "devices/devices.json",
  "devices/seen.json",
  "devices/failed-updates.json",
  "devices/removing.json",
  "devices/removed.json",
  "devices/systems.json",
  "devices/android.json",
  "devices/names.json",
  "devices/abilities.json",
  "devices/work-hours.json",
  "devices/pushes.json",
  "devices/push-fcm.json",
  "devices/push-withdrawals.json",
  "devices/push-letters.json",
  "devices/push-home.json",
  "devices/standbys.json",
  "devices/standby-locks.json",
  "devices/standby-secrets.json",
  "devices/take-over.json",
  "devices/returning.json",
  "sign-in-again.json",
  KEPT_JOBS_RECORD,
  "kept/left-out.json",
] as const;

/**
 * Which takeover made a home (docs/devices.md, "Taking over"): a copy keeps
 * it, but a move does not carry it, since the home a move makes was made by
 * no takeover.
 */
export const COPY_ONLY_ROOTS: readonly string[] = ["devices/take-over.json"];

/**
 * A task's files that belong to the computer its record is on, with the
 * file a write of each renames into place: its registered stops and keeps
 * (`stops.json`), whose commands were written for that computer, and what
 * its closes there could not stop (`leftovers.json`), which only that
 * computer can clear (docs/leftover-programs.md, "A first mate's move").
 */
const COMPUTER_TASK_FILES = new Set(
  [STOPS_FILE_NAME, KEPT_LEFTOVERS_FILE].flatMap((name) => [name, `${name}.next`]),
);

/**
 * Whether the record's file at `path` is one only the computer it is on
 * keeps: a task's `COMPUTER_TASK_FILES`, or the marker that lists a task's
 * leftovers there (`KEPT_INDEX_DIR`).
 */
export function staysWithComputer(path: string): boolean {
  const parts = path.split("/");
  return (
    parts[0] === "crewmates" &&
    parts.length === 3 &&
    (parts[1] === KEPT_INDEX_DIR || COMPUTER_TASK_FILES.has(parts[2] as string))
  );
}

/**
 * Whether a move carries the record's file at `path`: neither what only a
 * copy keeps, nor what stays with the computer (`staysWithComputer`), which
 * the computer the move leaves keeps for its own work (`takeStopsLeftHere`).
 * A copy still carries them, which a takeover sets aside or leaves for the
 * old home (`takeOverKept`).
 */
export function crossesInMove(path: string): boolean {
  return !COPY_ONLY_ROOTS.includes(path) && !staysWithComputer(path);
}

/**
 * The key of a home's way back (docs/devices.md, "An old home that
 * returns"), which never leaves the home: no copy or move carries it, and it
 * goes aside with the record once the first mate moved away.
 */
export const WAY_BACK_KEY = "devices/returning-key.json";

/**
 * The working folders a first mate's or supervision's Claude conversation
 * may have started in, relative to the data folder: the client keeps each
 * under a folder named after it (`encodeClaudeProjectDir`), which the move
 * carries as `claude/<n>/` and names after the same folder on the new home.
 */
export const CLAUDE_FOLDERS = [
  "",
  "firstmate",
  "firstmate/home",
  "firstmate/claude",
  "supervision",
  "supervision/home",
  "fleet/personal",
] as const;

/** The record's place for Claude's folder of `CLAUDE_FOLDERS[index]`. */
export const CLAUDE_PREFIX = "claude";

/** A task's own folders that are this computer's only: its temporary files and a move's packs. */
export const SKIPPED_IN_TASK = new Set(["temp", "move"]);

/**
 * The Antigravity sign-in's places in the record, by a file's path there: in
 * a task's sessions, and in the folder of a first mate that an earlier
 * version ran. One expression, since the record's thread reads it too
 * (`RecordPlaces`).
 */
export const SIGN_IN_PLACES = new RegExp(
  `^(?:firstmate|crewmates/[^/]+/sessions)/${CREW_SIGN_IN.source.slice(1)}`,
  "i",
);

/**
 * Whether the record's file at `path` is a sign-in, which belongs to this
 * computer (docs/devices.md, "What stays"): no move or copy carries it,
 * whatever kind of file stands there.
 */
export function signInStays(path: string): boolean {
  return SIGN_IN_PLACES.test(path);
}

export type RecordEntry = {
  /** Its place in the record, written with `/`. */
  path: string;
  abs: string;
  size: number;
  mtimeMs: number;
  /** A SQLite database: copied through its own backup, never byte for byte. */
  database: boolean;
};

export function isDatabaseFile(abs: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(abs, "r");
    const head = Buffer.alloc(SQLITE_HEADER.length);
    const read = readSync(fd, head, 0, head.length, 0);
    return read === head.length && head.equals(SQLITE_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function toRecordPath(path: string): string {
  return path.split(sep).join("/");
}

/**
 * Every file of the record in `userData`, and of the first mate's Claude
 * conversations in `claudeDir`, as it stands now. Links and anything that is
 * not a plain file are left out, and so are what SQLite keeps beside a
 * database and a sign-in (`signInStays`). With `kinds` false it reads only
 * each file's size, opening none, for the Ready list, and calls every file a
 * plain one.
 */
export function listRecord(
  userData: string,
  claudeDir: string | null,
  options: { kinds?: boolean } = {},
): RecordEntry[] {
  return [...recordEntries(userData, claudeDir, options)];
}

/**
 * How long the record's walk works before it lets the rest of the turn's
 * work run, in milliseconds. Counted in time, not files: a file opened to
 * tell a database costs about ten times one only measured, so a count of
 * files held the turn for over 100 ms on a record of opened files.
 */
export const WALK_SLICE_MS = 8;

/** How the walk is paced: `sliceMs` is `WALK_SLICE_MS` unless a test stands in a shorter one. */
export type WalkOptions = {
  kinds?: boolean;
  sliceMs?: number;
};

/**
 * The same walk as `listRecord`, handing each file to `each` and giving the
 * turn back after every `sliceMs` of work, so a record of many files never
 * holds up the rest of the process, such as the pings that keep a computer
 * connected, for the whole walk.
 */
export async function walkRecordInTurns(
  userData: string,
  claudeDir: string | null,
  each: (entry: RecordEntry) => void,
  { sliceMs = WALK_SLICE_MS, ...options }: WalkOptions = {},
): Promise<void> {
  const entries = recordEntries(userData, claudeDir, options);
  const turn = (): boolean => {
    const since = performance.now();
    for (let next = entries.next(); !next.done; next = entries.next()) {
      each(next.value);
      if (performance.now() - since >= sliceMs) return true;
    }
    return false;
  };
  while (turn()) await new Promise((resolve) => setImmediate(resolve));
}

/** Every file of the record, as `listRecord` answers it, read by `walkRecordInTurns`. */
export async function listRecordInTurns(
  userData: string,
  claudeDir: string | null,
  options: WalkOptions = {},
): Promise<RecordEntry[]> {
  const found: RecordEntry[] = [];
  await walkRecordInTurns(userData, claudeDir, (entry) => found.push(entry), options);
  return found;
}

function* recordEntries(
  userData: string,
  claudeDir: string | null,
  { kinds = true }: { kinds?: boolean },
): Generator<RecordEntry> {
  function* add(abs: string, path: string): Generator<RecordEntry> {
    let facts: ReturnType<typeof lstatSync>;
    try {
      facts = lstatSync(abs);
    } catch {
      return;
    }
    if (facts.isDirectory()) {
      yield* walk(abs, path);
      return;
    }
    if (!facts.isFile() || signInStays(path)) return;
    if (DATABASE_SIDECARS.some((suffix) => path.endsWith(suffix))) {
      const base = path.slice(0, path.lastIndexOf("-"));
      if (existsSync(join(dirname(abs), base.slice(base.lastIndexOf("/") + 1)))) return;
    }
    yield {
      path,
      abs,
      size: facts.size,
      mtimeMs: facts.mtimeMs,
      database: kinds && isDatabaseFile(abs),
    };
  }
  function* walk(dir: string, path: string): Generator<RecordEntry> {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${path}/${entry.name}`;
      const parts = child.split("/");
      if (parts[0] === "crewmates" && parts.length === 3 && SKIPPED_IN_TASK.has(entry.name))
        continue;
      yield* add(join(dir, entry.name), child);
    }
  }
  for (const root of RECORD_ROOTS) yield* add(join(userData, ...root.split("/")), root);
  if (claudeDir)
    for (const [index, folder] of CLAUDE_FOLDERS.entries()) {
      const dir = join(claudeDir, "projects", encodeClaudeProjectDir(join(userData, folder)));
      if (existsSync(dir)) yield* walk(dir, `${CLAUDE_PREFIX}/${index}`);
    }
}

/** Where a record path lands on the destination: in its data folder, or Claude's own folder. */
export function landingOf(path: string, userData: string, claudeDir: string): string | null {
  const parts = path.split("/");
  if (parts[0] === CLAUDE_PREFIX) {
    const folder = CLAUDE_FOLDERS[Number(parts[1])];
    if (folder === undefined || parts.length < 3) return null;
    return join(
      claudeDir,
      "projects",
      encodeClaudeProjectDir(join(userData, folder)),
      ...parts.slice(2),
    );
  }
  return join(userData, ...parts);
}

/**
 * The SHA-256 of a whole file, hex, answered only once the file is closed
 * again: Windows refuses to rename or remove a folder holding an open file,
 * so a rename right after a hash must not race the read's own close.
 */
export function hashFile(
  abs: string,
  open: (path: string) => ReadStream = createReadStream,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    let digest: string | null = null;
    open(abs)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => {
        digest = hash.digest("hex");
      })
      .on("close", () => {
        if (digest !== null) resolve(digest);
      });
  });
}

export const MOVED_AWAY_DIR = "moved-away";

/** Whether a first mate's record stands in the main data folder `homeData`, so its own app runs from it. */
export function firstMateLivesIn(homeData: string): boolean {
  return existsSync(join(homeData, "firstmate.db"));
}

/**
 * What goes aside with a record: its roots, and the word index made from it
 * (docs/task-record.md), which no move or copy carries, since any record's is
 * made again where it opens.
 */
const ASIDE_ROOTS: readonly string[] = [...RECORD_ROOTS, TASK_SEARCH_FILE];

/**
 * Sets the record in `userData` aside once the first mate moved away from
 * it, so nothing here opens it again: every record root, with what SQLite
 * kept beside its databases, goes under `moved-away/<move>/`. Nothing is
 * deleted. Answers where it went.
 */
export function setAsideRecord(
  userData: string,
  move: string,
  also: readonly string[] = [],
): string {
  const aside = join(userData, MOVED_AWAY_DIR, move);
  for (const root of [...ASIDE_ROOTS, ...also]) {
    const from = join(userData, ...root.split("/"));
    const extras = DATABASE_SIDECARS.map((suffix) => `${from}${suffix}`);
    for (const each of [from, ...extras]) {
      if (!existsSync(each)) continue;
      const to = join(aside, relative(userData, each));
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(each, to);
    }
  }
  return aside;
}

/**
 * Where what a first mate made on a computer goes once its move is undone:
 * the record it opened (`setPlacedAside`), and what was made again at a
 * restored path (`restoreAside`).
 */
export const MADE_SINCE_DIR = "made-since";

/** A root's own path, then each SQLite may keep beside it. */
function pathsOf(root: string): string[] {
  return [root, ...DATABASE_SIDECARS.map((suffix) => `${root}${suffix}`)];
}

/**
 * Moves what stands at `root`, a database's sidecars with it, under
 * `made-since`. One an earlier undo kept there stays: this one then goes
 * beside it, numbered, a database and its sidecars under one name.
 */
function moveMadeSince(userData: string, aside: string, root: string): void {
  const suffixes = ["", ...DATABASE_SIDECARS].filter((suffix) => existsSync(`${root}${suffix}`));
  if (!suffixes.length) return;
  const at = join(aside, MADE_SINCE_DIR, relative(userData, root));
  let to = at;
  for (let n = 2; suffixes.some((suffix) => existsSync(`${to}${suffix}`)); n++)
    to = join(dirname(at), `${n}-${basename(at)}`);
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  for (const suffix of suffixes) renameSync(`${root}${suffix}`, `${to}${suffix}`);
}

/**
 * Puts back what `setAsideRecord` set aside for `move`, for a move undone
 * before it finished; only what is there goes back, so a set-aside that
 * stopped part way is undone too, and so is a restore that did.
 */
export function restoreAside(userData: string, move: string, also: readonly string[] = []): void {
  const aside = join(userData, MOVED_AWAY_DIR, move);
  for (const root of [...ASIDE_ROOTS, ...also]) {
    const from = join(userData, ...root.split("/"));
    for (const each of pathsOf(from)) {
      const kept = join(aside, relative(userData, each));
      if (!existsSync(kept)) continue;
      // Something made the path again since it went aside: it goes aside in
      // turn, deleted nowhere, and the kept one takes its place.
      if (existsSync(each)) moveMadeSince(userData, aside, each);
      mkdirSync(dirname(each), { recursive: true, mode: 0o700 });
      renameSync(kept, each);
    }
  }
  pruneEmpty(aside);
}

/** Removes `dir` and the folders under it that hold nothing; a file anywhere keeps its folders. */
function pruneEmpty(dir: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  let empty = true;
  for (const entry of entries)
    if (!entry.isDirectory() || !pruneEmpty(join(dir, entry.name))) empty = false;
  if (empty) rmSync(dir, { recursive: true, force: true });
  return empty;
}

/** Removes what a move placed at the record's roots, after its own was set aside. */
export function removePlaced(userData: string, also: readonly string[] = []): void {
  for (const root of [...ASIDE_ROOTS, ...also])
    for (const each of pathsOf(join(userData, ...root.split("/")))) removeTreeSync(each);
}

/** The record's database, which a running first mate holds open: an undo takes it before anything else. */
export const DATABASE_ROOT: (typeof RECORD_ROOTS)[number] = "firstmate.db";

/**
 * Sets what a move placed at the record's roots aside under `made-since`,
 * for the undo of a move whose first mate may have written there: nothing is
 * deleted. `roots` are those of `ASIDE_ROOTS` unless named.
 */
export function setPlacedAside(
  userData: string,
  move: string,
  roots: readonly string[] = ASIDE_ROOTS,
): void {
  const aside = join(userData, MOVED_AWAY_DIR, move);
  for (const root of roots) moveMadeSince(userData, aside, join(userData, ...root.split("/")));
}

export { toRecordPath };
