import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { openFound } from "../files/noFollow";
import { inside } from "./projectReads";

/**
 * The folder reads macOS may hold behind its privacy question, as they run
 * in whichever process makes them (./folderReads.ts says which). Each answers
 * what it found, or its `UNREAD` answer when nothing could be read; none throws.
 */

export type InsideFile = { text: string } | "outside" | undefined;

/** One entry of a folder, at its real location; one that is `outside` is never read. */
export type InsideEntry = { name: string; kind: "folder" | "file" | "outside"; real: string };
export type InsideFolder = { real: string; entries: InsideEntry[] } | "outside" | undefined;

/** A folder's child folders: no hidden one, no symlink; none when it cannot be listed. */
async function childFolders(dir: string): Promise<string[]> {
  try {
    // A symlinked child is never a folder here, so the walk cannot leave the folder.
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** What is at a path, following symlinks as `stat` does; none when it cannot be read. */
async function pathKind(path: string): Promise<"folder" | "other" | "none"> {
  try {
    return (await stat(path)).isDirectory() ? "folder" : "other";
  } catch {
    return "none";
  }
}

/** A file's text, or undefined when it cannot be read. */
async function text(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The text of the file at `path` (absolute, or relative to `root`), undefined when none reads there. */
async function insideFile(root: string, path: string): Promise<InsideFile> {
  try {
    const top = await realpath(root);
    const real = await realpath(resolve(root, path));
    if (!inside(top, real)) return "outside";
    // Opening a named pipe waits for a writer that may never come.
    if (!(await lstat(real)).isFile()) return undefined;
    const handle = await openFound(top, relative(top, real).split(sep).join("/"));
    if (!handle) return "outside";
    try {
      return { text: (await handle.readFile("utf8")).replace(/^\uFEFF/, "") };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** The folder at `path` by name order, each link in it followed; undefined when none lists there. */
async function insideFolder(root: string, path: string): Promise<InsideFolder> {
  try {
    const top = await realpath(root);
    const real = await realpath(resolve(root, path));
    if (!inside(top, real)) return "outside";
    const entries: InsideEntry[] = [];
    for (const entry of await readdir(real, { withFileTypes: true })) {
      const { name } = entry;
      const at = join(real, name);
      if (entry.isDirectory()) entries.push({ name, kind: "folder", real: at });
      else if (entry.isFile()) entries.push({ name, kind: "file", real: at });
      else if (entry.isSymbolicLink()) {
        const target = await linkTarget(top, at);
        if (target) entries.push({ name, ...target });
      }
    }
    return { real, entries: entries.sort((a, b) => (a.name < b.name ? -1 : 1)) };
  } catch {
    return undefined;
  }
}

/** What a link leads to; undefined for one that leads to nothing. */
async function linkTarget(
  top: string,
  link: string,
): Promise<Omit<InsideEntry, "name"> | undefined> {
  try {
    const real = await realpath(link);
    if (!inside(top, real)) return { kind: "outside", real };
    const at = await stat(real);
    if (at.isDirectory()) return { kind: "folder", real };
    return at.isFile() ? { kind: "file", real } : undefined;
  } catch {
    return undefined;
  }
}

type Reads = {
  "child-folders": { args: [dir: string]; answer: string[] };
  "path-kind": { args: [path: string]; answer: "folder" | "other" | "none" };
  text: { args: [path: string]; answer: string | undefined };
  "inside-file": { args: [root: string, path: string]; answer: InsideFile };
  "inside-folder": { args: [root: string, path: string]; answer: InsideFolder };
};

export type FolderReadKind = keyof Reads;
export type FolderReadArgs<K extends FolderReadKind> = Reads[K]["args"];
export type FolderReadAnswer<K extends FolderReadKind> = Reads[K]["answer"];

export const READS_HERE: {
  [K in FolderReadKind]: (...args: FolderReadArgs<K>) => Promise<FolderReadAnswer<K>>;
} = {
  "child-folders": childFolders,
  "path-kind": pathKind,
  text,
  "inside-file": insideFile,
  "inside-folder": insideFolder,
};

/** What each read answers when nothing could be read, as its own failure does. */
export const UNREAD: { [K in FolderReadKind]: FolderReadAnswer<K> } = {
  "child-folders": [],
  "path-kind": "none",
  text: undefined,
  "inside-file": undefined,
  "inside-folder": undefined,
};

export function isFolderReadKind(kind: unknown): kind is FolderReadKind {
  return typeof kind === "string" && Object.hasOwn(READS_HERE, kind);
}

export function readHere<K extends FolderReadKind>(
  kind: K,
  ...args: FolderReadArgs<K>
): Promise<FolderReadAnswer<K>> {
  const read: (...args: FolderReadArgs<K>) => Promise<FolderReadAnswer<K>> = READS_HERE[kind];
  return read(...args);
}
