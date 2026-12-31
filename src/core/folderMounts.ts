import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { UnremovedMounts } from "@shared/folderMounts";
import { type SaidPart, saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { hostEnv } from "./hostEnv";
import { lstat, readdir, readFile, realpath, stat } from "./plainFs";
import { hostPlatform } from "./platform";

const execFileAsync = promisify(execFile);

/**
 * Whether a disk or a folder is mounted on a folder or anywhere inside it:
 * the one owner of that check, asked before the app moves or deletes a
 * task's folder (docs/task-retention.md, "What is mounted in a task's
 * folder"). A rename takes a mount along, and a recursive delete then
 * empties what is mounted.
 *
 * Linux and macOS are asked for their own list of mounts. Device numbers,
 * read folder by folder, miss a folder mounted from the same Linux disk,
 * take a layered Linux disk's own folders for mounts, and say nothing of a
 * folder without read permission, which the delete makes readable first.
 * Windows is read folder by folder: it mounts only whole volumes into a
 * folder, and a folder this account cannot read there is one the delete
 * cannot enter either.
 *
 * `none` is also the answer for a missing path, and for a link, which a
 * delete removes without following it. `unknown` means the mounts could not
 * be read, so nothing may go on a guess.
 */
export type FolderMounts = "none" | UnremovedMounts;

/**
 * `within` is the task's own folder when only a part of it would go: a part
 * that sits on something mounted between the two is mounted too.
 */
export async function folderMounts(folder: string, within = folder): Promise<FolderMounts> {
  const platform = hostPlatform();
  // Windows resolves a mounted volume that also has a letter to that letter,
  // away from the folder it is mounted on.
  const placed = platform === "win32" ? async (path: string) => resolve(path) : realpath;
  let above: [string, ...string[]];
  let isFolder: boolean;
  try {
    const found = await lstat(folder);
    if (found.isSymbolicLink()) return "none";
    isFolder = found.isDirectory();
    above = upTo(await placed(within), await placed(folder));
  } catch (caught) {
    return isMissing(caught) ? "none" : "unknown";
  }
  try {
    const mounted =
      platform === "linux"
        ? linuxHolds(await readFile("/proc/self/mountinfo", "utf8"), above)
        : platform === "darwin"
          ? macHolds(await macMounts(), above)
          : await volumeHeld(above, isFolder);
    return mounted ? "mounted" : "none";
  } catch {
    return "unknown";
  }
}

/** A folder left where it is because something is, or may be, mounted in it. */
export class FolderHoldsMount extends SaidError {
  constructor(
    readonly mounts: UnremovedMounts,
    folder: string,
  ) {
    super(saidPart("recordFolderHoldsMount", { folder }));
  }
}

/** What refuses a move or delete of a folder something is, or may be, mounted in. */
export async function mountRefusal(folder: string): Promise<FolderHoldsMount | null> {
  const mounts = await folderMounts(folder);
  return mounts === "none" ? null : new FolderHoldsMount(mounts, folder);
}

export async function refuseMounts(folder: string): Promise<void> {
  const refusal = await mountRefusal(folder);
  if (refusal) throw refusal;
}

/** Why something of a task's stays, as the blank of a note takes it. */
export function mountsSaid(mounts: UnremovedMounts): SaidPart {
  return saidPart(mounts === "mounted" ? "recordMountsStill" : "recordMountsUnread");
}

/** The folder, then each one above it up to `within`. */
function upTo(within: string, folder: string): [string, ...string[]] {
  const folders: [string, ...string[]] = [folder];
  for (let at = folder; at !== within && at !== dirname(at); ) {
    at = dirname(at);
    folders.push(at);
  }
  return folders;
}

/**
 * One line per mount: its place is the fifth field, with a space, a tab, a
 * line break and a backslash in it written as octal, and a lone `-` ends the
 * optional fields after it. Anything else is no list to delete by.
 */
function linuxHolds(list: string, above: readonly [string, ...string[]]): boolean {
  const lines = list.split("\n");
  if (lines.pop() !== "" || lines.length === 0) throw new Error("the list of mounts is cut short");
  const places = lines.map((line) => {
    const fields = line.split(" ");
    const place = fields[4];
    if (!place?.startsWith("/") || !fields.includes("-", 6))
      throw new Error("a mount could not be read");
    return place.replace(/\\([0-7]{3})/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 8)),
    );
  });
  return places.some((place) => above.includes(place) || place.startsWith(`${above[0]}/`));
}

/** By its full path: a person's own search path may name another program first. */
async function macMounts(): Promise<string> {
  const { stdout } = await execFileAsync("/sbin/mount", [], { env: hostEnv(), timeout: 10_000 });
  return stdout;
}

const MAC_DATA_VOLUME = "/System/Volumes/Data";

/**
 * Each mount reads `<source> on <folder> (<type>, <options>)` with nothing in
 * the folder's name escaped, so a folder is looked for in the text instead
 * of the text being cut into fields. A folder on the writable volume can be
 * named with that volume's own path or without it.
 */
function macHolds(list: string, above: readonly [string, ...string[]]): boolean {
  if (!list.includes(" on / (")) throw new Error("the list of mounts is cut short");
  const places = list.replaceAll(` on ${MAC_DATA_VOLUME}/`, " on /");
  const named = (folder: string) =>
    folder.startsWith(`${MAC_DATA_VOLUME}/`) ? folder.slice(MAC_DATA_VOLUME.length) : folder;
  return (
    above.some((folder) => places.includes(` on ${named(folder)} (`)) ||
    places.includes(` on ${named(above[0])}/`)
  );
}

/** Whether the folder, one above it or one inside it sits on another volume than the folder over it. */
async function volumeHeld(
  above: readonly [string, ...string[]],
  isFolder: boolean,
): Promise<boolean> {
  const top = above.at(-1) ?? above[0];
  // The folder over it may be a link to another disk, which `lstat` would number.
  const { dev } = await stat(dirname(top));
  for (const folder of above) if ((await lstat(folder)).dev !== dev) return true;
  let level = isFolder ? [above[0]] : [];
  while (level.length > 0) {
    const inside = (await Promise.all(level.map(foldersIn))).flat();
    if (inside.some((found) => found.dev !== dev)) return true;
    level = inside.map((found) => found.path);
  }
  return false;
}

async function foldersIn(folder: string): Promise<{ path: string; dev: number }[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((caught: unknown) => {
    if (isMissing(caught) || isRefused(caught)) return [];
    throw caught;
  });
  const found = await Promise.all(
    entries
      // A mounted volume is listed as a link there, and only `lstat` tells the two apart.
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map(async (entry) => {
        const path = join(folder, entry.name);
        const inside = await lstat(path).catch((caught: unknown) => {
          if (isMissing(caught)) return undefined;
          throw caught;
        });
        return inside?.isDirectory() ? [{ path, dev: inside.dev }] : [];
      }),
  );
  return found.flat();
}

function isMissing(caught: unknown): boolean {
  const { code } = caught as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isRefused(caught: unknown): boolean {
  const { code } = caught as NodeJS.ErrnoException;
  return code === "EACCES" || code === "EPERM";
}
