import { basename, join } from "node:path";
import { mkdir, open, rm } from "../plainFs";
import { type EntryKind, entriesOf } from "./noFollow";

/**
 * The files of a task's folder that only read right together, for every
 * place that puts a newer copy of the folder over an older one file by file:
 * a computer's work handed to the first mate, a moved task's work unpacked,
 * and a conversation's record brought home again.
 *
 * - A database and the files SQLite opens by name beside it. A log, or an
 *   undo journal, left from the older database is applied to the newer one
 *   when a program next opens it, which puts old pages back and cuts the
 *   file short, and SQLite's own check may still pass.
 * - A git folder: a branch in a file of its own wins over the same branch
 *   in `packed-refs`, so an older branch file left beside a newer packed one
 *   points the branch back at the older commit.
 *
 * The rule's reasons: docs/helper/files-that-read-together.md.
 */

/** What SQLite opens by name beside a database: its log, the log's shared index and its undo journal. */
export const DATABASE_SIDECARS = ["-wal", "-shm", "-journal"] as const;

// i18n-exempt: the bytes every SQLite file starts with
export const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

/** How an undo journal SQLite would play back starts; without it, SQLite ignores the file. */
const JOURNAL_HEADER = Buffer.from([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]);

/** What the older copy gives up, by `/`-joined paths under the folder, before any newer file lands. */
export type OlderPieces = {
  /** Side files of a database whose newer copy arrives. */
  sideFiles: string[];
  /** Git folders whose newer copy arrives; none is inside another. */
  gitFolders: string[];
  /**
   * Arriving logs that must not land: their own database does not arrive,
   * and the older copy's, which they do not belong to, stands here.
   */
  strayLogs: string[];
};

/**
 * What of the older copy at `dir` cannot stay beside the `arriving` files,
 * given whole: which file is listed first never matters. Nothing reached
 * through a link is named.
 */
export async function olderPieces(arriving: readonly string[], dir: string): Promise<OlderPieces> {
  const names = new Set(arriving);
  const older = new OlderCopy(dir);
  const gitFolders: string[] = [];
  for (const folder of gitFoldersAmong(arriving)) {
    if (gitFolders.some((outer) => folder.startsWith(`${outer}/`))) continue;
    if ((await older.kind(`${folder}/HEAD`)) !== undefined) gitFolders.push(folder);
  }
  const sideFiles: string[] = [];
  const strayLogs: string[] = [];
  for (const name of names) {
    if (gitFolders.some((folder) => name.startsWith(`${folder}/`))) continue;
    for (const suffix of DATABASE_SIDECARS)
      if (await older.holdsSideFile(name, suffix)) sideFiles.push(`${name}${suffix}`);
    const database = /^(.+)-(?:wal|shm)$/.exec(name)?.[1];
    if (database && !names.has(database) && (await older.starts(database, SQLITE_HEADER)))
      strayLogs.push(name);
  }
  return { sideFiles, gitFolders, strayLogs };
}

/**
 * Clears `olderPieces` from `dir`, for a copy the arriving one replaces. A
 * moved task's files all crossed when it left. A record brought home may have
 * been written here since (`RecordCopy.copyAgain`), and those pieces go with
 * the database or branch they belong to, which the arriving one replaces
 * anyway. A git folder keeps its `objects`, which are named by their content
 * and so never disagree with the newer ones: a commit only the older copy
 * holds stays readable. A side file `landed` answers is already the newer
 * copy's and stays. Answers the arriving logs to leave out.
 */
export async function clearOlderPieces(
  arriving: readonly string[],
  dir: string,
  landed?: (sideFiles: string[]) => Promise<ReadonlySet<string>>,
): Promise<ReadonlySet<string>> {
  const { sideFiles, gitFolders, strayLogs } = await olderPieces(arriving, dir);
  const kept = sideFiles.length > 0 ? await landed?.(sideFiles) : undefined;
  for (const name of sideFiles)
    if (!kept?.has(name)) await rm(join(dir, ...name.split("/")), { force: true });
  for (const folder of gitFolders) {
    const at = join(dir, ...folder.split("/"));
    for (const entry of await entriesOf(at))
      if (entry.name !== "objects")
        await rm(join(at, entry.name), { recursive: true, force: true });
  }
  return new Set(strayLogs);
}

/**
 * Makes the folders git needs to take each arrived git folder for one: a
 * list of files names no empty folder, and `refs` is empty once git packed
 * the branches.
 */
export async function completeGitFolders(arrived: readonly string[], dir: string): Promise<void> {
  for (const folder of gitFoldersAmong(arrived))
    for (const needed of ["refs", "objects"])
      await mkdir(join(dir, ...folder.split("/"), needed), { recursive: true, mode: 0o700 });
}

/** The git folders among these files, bare ones and submodules' too, outer ones first. */
function gitFoldersAmong(files: readonly string[]): string[] {
  const names = new Set(files);
  const holdsObjects = new Set<string>();
  for (const name of files)
    for (let at = name.indexOf("/objects/"); at >= 0; at = name.indexOf("/objects/", at + 1))
      holdsObjects.add(name.slice(0, at));
  return files
    .filter((name) => name.endsWith("/HEAD"))
    .map((name) => name.slice(0, -"/HEAD".length))
    .filter(
      (folder) =>
        basename(folder) === ".git" || (names.has(`${folder}/config`) && holdsObjects.has(folder)),
    )
    .sort((a, b) => a.length - b.length);
}

/**
 * What stands in the older copy, each folder listed once and entered only as
 * a real folder: a name that leads through a link, or out of the copy, is in
 * no listing.
 */
class OlderCopy {
  private readonly listings = new Map<string, Promise<Map<string, EntryKind>>>();

  constructor(private readonly dir: string) {}

  async kind(name: string): Promise<EntryKind | undefined> {
    const slash = name.lastIndexOf("/");
    return (await this.listing(name.slice(0, Math.max(slash, 0)))).get(name.slice(slash + 1));
  }

  /** Whether a plain file stands at `name` and begins with `header`. */
  async starts(name: string, header: Buffer): Promise<boolean> {
    return (await this.kind(name)) === "file" && startsWith(this.at(name), header);
  }

  /**
   * Whether the database at `name` has a side file there that SQLite would
   * use. `-journal` is also an ordinary word to end a name with, so that one
   * is told by how it starts.
   */
  async holdsSideFile(name: string, suffix: (typeof DATABASE_SIDECARS)[number]): Promise<boolean> {
    if (suffix === "-journal") return this.starts(`${name}${suffix}`, JOURNAL_HEADER);
    const kind = await this.kind(`${name}${suffix}`);
    return kind === "file" || kind === "link";
  }

  private listing(folder: string): Promise<Map<string, EntryKind>> {
    let listing = this.listings.get(folder);
    if (!listing) {
      listing = this.list(folder);
      this.listings.set(folder, listing);
    }
    return listing;
  }

  private async list(folder: string): Promise<Map<string, EntryKind>> {
    if (folder && (await this.kind(folder)) !== "folder") return new Map();
    return new Map((await entriesOf(this.at(folder))).map(({ name, kind }) => [name, kind]));
  }

  private at(name: string): string {
    return join(this.dir, ...name.split("/"));
  }
}

async function startsWith(file: string, header: Buffer): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(header.length);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.equals(header);
  } finally {
    await handle.close();
  }
}
