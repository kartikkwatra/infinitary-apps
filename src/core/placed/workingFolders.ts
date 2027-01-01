import { realpath } from "node:fs/promises";
import { sep } from "node:path";
import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { hostPlatform } from "../platform";
import { readLsof } from "./openFiles";
import { readProcessPass } from "./processResources";
import { readWindowsPlaces } from "./windowsProcesses";

/**
 * The folder each program works in, and the open task whose folders hold it
 * (docs/helper.md, "Running tasks’ resource use"). A test runner left behind
 * when its shell ended is reparented away from the task's tree, but it still
 * works in the task's working copy or temporary folder, so its memory counts
 * against that task rather than against programs no task owns.
 */

/** A live task here and the folders it works in: its working copy and temporary folder. */
export type TaskFolders = { taskId: string; folders: readonly string[] };

/** The folders' own spellings and their real paths, without a trailing separator. */
export async function prefixesOf(folders: readonly string[]): Promise<string[]> {
  const prefixes = new Set<string>();
  for (const folder of folders) {
    const trimmed = folder.replace(/[\\/]+$/, "");
    if (!trimmed) continue;
    prefixes.add(trimmed);
    const real = await realpath(trimmed).catch(() => undefined);
    if (real) prefixes.add(real.replace(/[\\/]+$/, ""));
  }
  return [...prefixes];
}

/** How paths compare under `separator`: Windows' without case, as it names them. */
export function pathFold(separator: string): (text: string) => string {
  return separator === "\\" ? (text) => text.toLowerCase() : (text) => text;
}

/** The path is one of the folders or inside one. */
export function under(path: string, prefixes: readonly string[], separator: string = sep): boolean {
  const fold = pathFold(separator);
  const folded = fold(path);
  return prefixes.some((prefix) => {
    const at = fold(prefix);
    return folded === at || folded.startsWith(`${at}${separator}`);
  });
}

/**
 * Each task folder, folded as `under` compares it, and the tasks it is a folder
 * of, with every length those folders have, shortest first. Built once a
 * reading, so each path is looked up only at the lengths a task folder has,
 * instead of being tested against every task's folders or cut at every
 * separator; either cost about 3 microseconds an open file, 400 ms at 130,000.
 */
export type FolderIndex<T> = {
  separator: string;
  tasks: ReadonlyMap<string, readonly T[]>;
  lengths: readonly number[];
};

export function folderIndex<T extends { prefixes: readonly string[] }>(
  tasks: readonly T[],
  separator: string = sep,
): FolderIndex<T> {
  const fold = pathFold(separator);
  const index = new Map<string, T[]>();
  for (const task of tasks)
    for (const prefix of task.prefixes) {
      const at = fold(prefix);
      const holders = index.get(at);
      if (!holders) index.set(at, [task]);
      else if (!holders.includes(task)) holders.push(task);
    }
  const lengths = [...new Set([...index.keys()].map((folder) => folder.length))].sort(
    (a, b) => a - b,
  );
  return { separator, tasks: index, lengths };
}

/**
 * The tasks one of whose folders holds one of `files`: the file itself or the
 * text before a separator in it, the cases where `under` finds a folder equal
 * to the file or the file starting with the folder and a separator.
 */
export function tasksHoldingFiles<T>(files: readonly string[], index: FolderIndex<T>): Set<T> {
  const held = new Set<T>();
  if (index.tasks.size === 0) return held;
  const { separator, lengths } = index;
  const fold = pathFold(separator);
  // The folder last looked up at each length: the next file most often lies in
  // the same one, and comparing with it is cheaper than cutting and hashing it.
  // The comparison is `lastIndexOf(folder, 0) === 0`, which measured five times
  // faster than `startsWith(folder)` over lsof's paths in Node 24.
  const last: (string | undefined)[] = lengths.map(() => undefined);
  for (const file of files) {
    const folded = fold(file);
    for (let at = 0; at < lengths.length; at++) {
      const length = lengths[at] as number;
      if (length > folded.length) break;
      if (length < folded.length && !folded.startsWith(separator, length)) continue;
      const before = last[at];
      if (before !== undefined && folded.lastIndexOf(before, 0) === 0) continue;
      const folder = folded.slice(0, length);
      last[at] = folder;
      for (const task of index.tasks.get(folder) ?? []) held.add(task);
    }
  }
  return held;
}

/** Each program's working folder from lsof's `-d cwd -F pn` listing on a Mac. */
export function workingFoldersFromLsof(text: string): Map<number, string> {
  const folders = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    else if (line[0] === "n" && Number.isSafeInteger(pid) && pid > 0) folders.set(pid, value);
  }
  return folders;
}

/**
 * Each of this user's programs' working folder, or null when none could be
 * read. Only the folder is read, never arguments or environment, and it
 * never leaves this computer.
 */
export async function readWorkingFolders(
  pids: readonly number[],
): Promise<Map<number, string> | null> {
  const platform = hostPlatform();
  if (platform === "darwin") {
    const uid = process.getuid?.();
    const listed = await readLsof(
      ["-a", "-d", "cwd", ...(uid === undefined ? [] : ["-u", String(uid)]), "-F", "pn"],
      { timeoutMs: RESOURCE_READ_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
    );
    return listed === null ? null : workingFoldersFromLsof(listed);
  }
  if (platform === "win32") {
    const places = readWindowsPlaces(pids, { image: false });
    if (!places) return null;
    return new Map(
      [...places].flatMap(([pid, place]) => (place.folder ? [[pid, place.folder] as const] : [])),
    );
  }
  if (platform !== "linux") return null;
  // Linux reads every program's folder in the process table's own pass (`readProcessPass`).
  const { rows, folders } = await readProcessPass();
  if (!rows || !folders) return null;
  const wanted = new Set(pids);
  return new Map([...folders].filter(([pid]) => wanted.has(pid)));
}

/**
 * Which task's folders hold each program's working folder; a program in none is
 * left out, and one several tasks' folders hold is the first listed task's.
 */
export async function folderOwners(
  workingFolders: ReadonlyMap<number, string>,
  tasks: readonly TaskFolders[],
): Promise<Map<number, string>> {
  const places = await Promise.all(
    tasks.map(async (task) => ({ taskId: task.taskId, prefixes: await prefixesOf(task.folders) })),
  );
  return ownersAmong(workingFolders, places);
}

/**
 * `folderOwners` over folders already resolved. It looks each folder up once,
 * since testing about 900 programs against every folder of 270 open tasks held
 * the main thread for 50 ms and more at a time (INF-23458).
 */
export function ownersAmong(
  workingFolders: ReadonlyMap<number, string>,
  places: readonly { taskId: string; prefixes: readonly string[] }[],
  separator: string = sep,
): Map<number, string> {
  const owners = new Map<number, string>();
  const index = folderIndex(places, separator);
  for (const [pid, folder] of workingFolders) {
    const held = tasksHoldingFiles([folder], index);
    const [only] = held;
    const place = held.size > 1 ? places.find((candidate) => held.has(candidate)) : only;
    if (place) owners.set(pid, place.taskId);
  }
  return owners;
}
