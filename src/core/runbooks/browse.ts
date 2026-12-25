import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { CARD_FILE_PIECE_BYTES } from "@shared/cardFiles";

/** Names travel with forward slashes even when the first mate runs on Windows. */
export async function runbookFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function list(folder: string, prefix: string) {
    if (!(await lstat(folder)).isDirectory()) return;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await list(path, `${name}/`);
      else if (entry.isFile() && (await lstat(path)).nlink === 1) files.push(name);
    }
  }
  await list(root, "");
  return files.sort();
}

/** Only directory entries the host can list count, not path syntax or links.
 * Check again for each piece: a folder may have changed since the view opened. */
async function plainFile(root: string, file: string) {
  let path = root;
  for (const name of file.split("/")) {
    if (!(await lstat(path)).isDirectory() || !(await readdir(path)).includes(name))
      throw new Error("Choose a file in this runbook folder.");
    path = join(path, name);
  }
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Choose a plain runbook file.");
  return { path, stat };
}

export async function readRunbookPiece(root: string, file: string, offset: number) {
  const { path } = await plainFile(root, file);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    const { stat } = await plainFile(root, file);
    if (
      !opened.isFile() ||
      stat.dev !== opened.dev ||
      stat.ino !== opened.ino ||
      offset > stat.size
    )
      throw new Error("Open the runbook folder again.");
    const buffer = Buffer.alloc(Math.min(CARD_FILE_PIECE_BYTES, stat.size - offset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    return { data: buffer.toString("base64", 0, bytesRead), size: stat.size };
  } finally {
    await handle.close();
  }
}
