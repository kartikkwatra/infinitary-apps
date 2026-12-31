import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hostPlatform } from "../platform";

type Place = { platform: NodeJS.Platform; home: string };

const here = (): Place => ({ platform: hostPlatform(), home: homedir() });

/** Where the home's Secrets keep each use's private folder (docs/secrets.md, "Where a run's folder is"). */
export function homeSecretRunsDir(userData: string, place = here()): string {
  return plainlySpelled(insideHome(join(userData, "secrets")), place);
}

/** The same on a computer that runs work, whose data folder is `dataDir`. */
export function workSecretRunsDir(dataDir: string, place = here()): string {
  return plainlySpelled(insideWork(dataDir), place);
}

/**
 * The folders a start sweeps: the one uses bind in now, and the one inside
 * the data folder, where a version before this one may have left some.
 */
export function homeSecretRunsLeft(dir: string, runsDir: string): string[] {
  return [...new Set([runsDir, insideHome(dir)])];
}

export function workSecretRunsLeft(dataDir: string, runsDir: string): string[] {
  return [...new Set([runsDir, insideWork(dataDir)])];
}

/** Where a Secrets owner makes its uses' folders: the place it was given, else inside its own folder. */
export function runsDirOf(options: { dir: string; runsDir?: string }): string {
  return options.runsDir ?? insideHome(options.dir);
}

function insideHome(dir: string): string {
  return join(dir, "runs");
}

function insideWork(dataDir: string): string {
  return join(dataDir, "secret-runs");
}

/**
 * `inside` itself unless a file address spells it another way, as it writes a
 * space `%20`: a script that takes its own folder from such an address, or
 * leaves it unquoted in a shell, saves outside a folder so named. Only a Mac
 * has another place, since its data folder is always under "Application
 * Support" while the person's Library is closed to other accounts.
 * Never `~/Library/Caches`, which the system and cleaning tools may empty
 * while a run waits days for its card. The name is `inside`'s own mark, so
 * one install's sweep never reaches another's runs.
 */
function plainlySpelled(inside: string, { platform, home }: Place): string {
  if (platform !== "darwin" || pathToFileURL(inside).pathname === inside) return inside;
  const mark = createHash("sha256").update(resolve(inside)).digest("hex").slice(0, 16);
  // i18n-exempt: folder names on disk, never shown as words
  return join(home, "Library", "Infinitary", "secret-runs", mark);
}
