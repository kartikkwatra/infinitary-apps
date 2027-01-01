import { constants } from "node:fs";
import { lstat, open, opendir, realpath, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { DiskOwnBasis, DiskRoot } from "@shared/diskResources";
import { hostPlatform } from "../platform";
import { folderEntries } from "../workspace/macFiles";

export type OwnSpaceFolder = {
  taskId: string;
  root: Exclude<DiskRoot, "task">;
  path: string;
};
/** Folders in the order to measure them, and the volumes to measure on. */
export type OwnSpaceRequest = { devices: bigint[]; folders: OwnSpaceFolder[] };
/**
 * First where the folders to measure are, by their index in the request, then each one as it is
 * done, so a reader that stops waiting keeps what came. A folder never answered was not measured.
 */
export type OwnSpaceMessage =
  | { placed: { folder: number; device: bigint }[] }
  | { folder: number; ownBytes: number; basis: DiskOwnBasis };

const FOLDERS_AT_ONCE = 4;

/**
 * Measures what each folder alone holds: bytes no other file shares, so what emptying it would
 * give back. It reads names and sizes, follows no link, stays on the folder's volume, and a file
 * or folder that goes away meanwhile counts nothing. It runs in a process its caller can end
 * (./diskVolumeProcess.ts), since a full disk can hold any read for minutes.
 */
export async function measureOwnSpace(
  { devices, folders }: OwnSpaceRequest,
  answer: (message: OwnSpaceMessage) => void,
): Promise<void> {
  const wanted = new Set(devices);
  const found = await Promise.all(
    folders.map(async ({ taskId, path }, folder) => {
      try {
        const real = await realpath(path);
        const meta = await stat(real, { bigint: true });
        if (!meta.isDirectory() || !wanted.has(meta.dev)) return [];
        return [{ folder, taskId, path: real, device: meta.dev, key: `${meta.dev}:${meta.ino}` }];
      } catch {
        // A folder never made, or already gone, holds nothing.
        return [];
      }
    }),
  );
  const placed = found.flat();
  const holders = new Map<string, Set<string>>();
  for (const { key, taskId } of placed)
    holders.set(key, (holders.get(key) ?? new Set()).add(taskId));
  // A folder two tasks work in is neither one's own to clear.
  const own = placed.filter(({ key }) => holders.get(key)?.size === 1);
  answer({ placed: own.map(({ folder, device }) => ({ folder, device })) });
  const next = own.values();
  await Promise.all(
    Array.from({ length: Math.min(FOLDERS_AT_ONCE, own.length) }, async () => {
      for (let one = next.next(); !one.done; one = next.next()) {
        const { folder, path, device } = one.value;
        const size = await ownSpaceOf(path, device).catch(() => undefined);
        if (size) answer({ folder, ...size });
      }
    }),
  );
}

type Entry = { kind: "file" | "folder" | "other"; name: string } & (
  | { inode: bigint; links: number; bytes: number }
  | { inode?: undefined }
);

async function ownSpaceOf(
  root: string,
  device: bigint,
): Promise<{ ownBytes: number; basis: DiskOwnBasis }> {
  const mac = hostPlatform() === "darwin";
  let basis: DiskOwnBasis = mac ? "unshared" : await basisHere(root);
  // A file with more names counts only once each of them was met here: one elsewhere keeps it.
  const linked = new Map<bigint, number>();
  let ownBytes = 0;
  const waiting = [root];
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    let entries: Entry[];
    try {
      if (mac) {
        const read = await macEntries(path, device);
        if (read.some(({ kind, unshared }) => kind === "file" && !unshared)) basis = "allocated";
        entries = read;
      } else entries = await listedEntries(path, device, basis);
    } catch (error) {
      if (path === root) throw error;
      continue;
    }
    for (const entry of entries) {
      if (entry.kind === "folder") waiting.push(join(path, entry.name));
      if (entry.kind !== "file" || entry.inode === undefined) continue;
      if (entry.links > 1) {
        const met = (linked.get(entry.inode) ?? 0) + 1;
        linked.set(entry.inode, met);
        if (met !== entry.links) continue;
      }
      ownBytes += entry.bytes;
    }
  }
  return { ownBytes, basis };
}

async function macEntries(path: string, device: bigint) {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;
  const folder = await open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    // Another volume mounted inside the folder is not this volume's space.
    if ((await folder.stat({ bigint: true })).dev !== device) return [];
    return await folderEntries(folder.fd);
  } finally {
    await folder.close();
  }
}

async function listedEntries(path: string, device: bigint, basis: DiskOwnBasis): Promise<Entry[]> {
  const entries: Entry[] = [];
  for await (const { name } of await opendir(path)) {
    const meta = await lstat(join(path, name), { bigint: true }).catch(() => undefined);
    if (!meta || meta.dev !== device) continue;
    entries.push({
      name,
      kind: meta.isDirectory() ? "folder" : meta.isFile() ? "file" : "other",
      inode: meta.ino,
      links: Number(meta.nlink),
      bytes: Number(basis === "logical" ? meta.size : meta.blocks * 512n),
    });
  }
  return entries;
}

/** Linux's magic numbers of the file systems whose files never share blocks: ext2 to ext4, and tmpfs. */
const NEVER_SHARES = new Set([0xef53, 0x0102_1994]);

async function basisHere(path: string): Promise<DiskOwnBasis> {
  if (hostPlatform() === "win32") return "logical";
  return NEVER_SHARES.has((await statfs(path)).type) ? "unshared" : "allocated";
}
