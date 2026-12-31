import { join } from "node:path";
import { writtenFor } from "../devices/identity";
import { readdir, rename } from "../plainFs";
import { hostPlatformProfile } from "../platform";

/**
 * What the system answers when it will not move or remove a file: on Windows
 * mostly because a program has it, or a file under it, open.
 */
const HELD_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** How long a look for the file itself takes at most, in a folder that may hold a whole record. */
const LOOK_MS = 4_000;
/** How many entries of a folder are tried at once: each waits on the disk. */
const TRIED_AT_ONCE = 16;

/**
 * The path a failure to move or remove something names, or null for any
 * other failure. What a `writePrivate` could not put in a file's place is
 * refused for that file, which another program has open, not for itself.
 */
export function heldIn(caught: unknown): string | null {
  const { code, path, dest } = (caught ?? {}) as NodeJS.ErrnoException & { dest?: string };
  if (!code || !HELD_CODES.has(code) || !path) return null;
  return dest && writtenFor(dest, path) ? dest : path;
}

/**
 * The file that keeps `path` from being moved or removed. Windows names only
 * the folder it was asked to move, so each file under it is tried by giving
 * it the name it has, which changes nothing and which Windows refuses for a
 * file another program keeps from being moved. `last`, the answer of an
 * earlier look, is tried first. Answers `path` itself where nothing under it
 * refuses, the look runs out of time, or the system refuses no such thing.
 */
export async function heldFile(
  path: string,
  last?: string,
  options: { refuses?: (path: string) => Promise<boolean>; lookMs?: number } = {},
): Promise<string> {
  const refuses = options.refuses ?? (hostPlatformProfile().windows ? refusesItsName : null);
  if (!refuses) return path;
  if (last && (await refuses(last))) return last;
  const until = Date.now() + (options.lookMs ?? LOOK_MS);
  const under = async (dir: string): Promise<string | null> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    // Files first: a file is the answer, and a folder is refused for what is under it.
    for (let at = 0; at < entries.length; at += TRIED_AT_ONCE) {
      if (Date.now() > until) return null;
      const files = entries.slice(at, at + TRIED_AT_ONCE).filter((entry) => !entry.isDirectory());
      const tried = await Promise.all(
        files.map(async ({ name }) => ((await refuses(join(dir, name))) ? join(dir, name) : null)),
      );
      const found = tried.find((each) => each !== null);
      if (found) return found;
    }
    for (const entry of entries) {
      if (Date.now() > until) return null;
      if (!entry.isDirectory()) continue;
      const each = join(dir, entry.name);
      const found = (await refuses(each)) ? ((await under(each)) ?? each) : null;
      if (found) return found;
    }
    return null;
  };
  return (await under(path)) ?? path;
}

async function refusesItsName(path: string): Promise<boolean> {
  try {
    await rename(path, path);
    return false;
  } catch (caught) {
    return heldIn(caught) !== null;
  }
}
