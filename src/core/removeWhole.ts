import { chmodSync, lstatSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { hostPlatformProfile } from "./platform";

/**
 * Deletes a folder, file or link, whole, and never anything a link in it
 * leads to; nothing there is no error. Electron's own `rmSync` on Windows
 * takes a junction (`folderLinkType`) for the folder it leads to: with
 * `recursive` it empties that folder, and without it refuses the link. Plain
 * Node does neither, so only a test inside Electron sees it. Every link goes
 * by itself first, and one that cannot be unlinked throws before the
 * recursive delete could go through it. `fs.promises.rm` keeps to the link.
 *
 * That `rmSync` also refuses a read-only file on Windows, such as a pack Git
 * wrote or a copy of one, which `unlinkSync` takes. So after a refusal each
 * file goes by itself. Its mode is never changed: a hard link shares it with
 * a file outside.
 */
export function removeTreeSync(path: string, options: { maxRetries?: number } = {}): void {
  const remove = () => rmSync(path, { recursive: true, force: true, ...options });
  if (!hostPlatformProfile().windows) {
    remove();
    return;
  }
  unlinkEach(path, "links");
  try {
    remove();
  } catch {
    unlinkEach(path, "everything");
    remove();
  }
}

function unlinkEach(path: string, which: "links" | "everything"): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) unlinkInside(path, which);
  else if (stat && (stat.isSymbolicLink() || which === "everything")) unlinkSync(path);
}

// The listing's own types: Electron's `lstat` shows an `.asar` file as a folder.
function unlinkInside(dir: string, which: "links" | "everything"): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) unlinkInside(path, which);
    else if (entry.isSymbolicLink() || which === "everything") unlinkSync(path);
  }
}

/**
 * `removeTreeSync`, answering true once it is gone. A folder in it
 * that a build or a job left read-only is made writable to its owner, and the delete
 * tried once more.
 */
export function removeAll(path: string): boolean {
  try {
    removeTreeSync(path);
    return true;
  } catch {
    // Tried once more below.
  }
  try {
    writable(path);
    removeTreeSync(path);
    return true;
  } catch {
    return false;
  }
}

function writable(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return;
  chmodSync(path, (stat.mode & 0o7777) | 0o700);
  for (const entry of readdirSync(path)) writable(join(path, entry));
}
