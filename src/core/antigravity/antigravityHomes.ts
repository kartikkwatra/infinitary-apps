import { chmod, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { AGY_OWN_TOKEN_FILE_NAMES, ANTIGRAVITY_APP_DATA_DIR_NAME } from "./antigravityFolder";

/** The crewmate's own program folder, at the top of its record folder. */
const CREW_HOME_NAME = "antigravity";

/**
 * A crewmate's own folder for the program (`--gemini-dir`), beside its
 * record and shared by the task's sessions, never the person's own
 * Antigravity folder: the program loads the rules, skills, hooks and MCP
 * servers it finds there, which nothing in `agy acp` turns off, and their
 * tools and skills share its 20,000-token budget with the app's own, so a
 * person's skills could make it cut one of the app's tools. For a folder
 * account, `antigravity-cli` stays a real directory inside this folder so
 * each task keeps its own `agy` conversations (`conversations/`, `brain/`),
 * and only `antigravity-cli/antigravity-oauth-token` links to the account's
 * token file (symlink on POSIX, hard link on Windows) without copying it.
 */
export async function antigravityCrewHome(recordDir: string): Promise<string> {
  const home = join(recordDir, CREW_HOME_NAME);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  return home;
}

/** Where a crewmate's own program folder may hold the account's sign-in, by the path under its record folder. */
const CREW_SIGN_IN_NAMES = new Set(
  AGY_OWN_TOKEN_FILE_NAMES.map((name) =>
    [CREW_HOME_NAME, ANTIGRAVITY_APP_DATA_DIR_NAME, name].join("/").toLowerCase(),
  ),
);

/**
 * Whether a file of a record folder, by its `/`-separated path there, is the
 * sign-in `antigravityCrewHome`'s folder may hold: a link to the account's
 * token, or a token the program wrote there itself. Matched by name alone,
 * since a Windows hard link reads as an ordinary file, and without case,
 * since a Mac or Windows folder answers to any case.
 */
export function isCrewSignIn(recordName: string): boolean {
  return CREW_SIGN_IN_NAMES.has(recordName.toLowerCase());
}

/**
 * Removes each file `isCrewSignIn` names from a record folder no program
 * runs in now, a link as a link, and answers their paths there; the rest of
 * the record stays. A run here makes its link anew when it starts, so only a
 * run still going needs the file. A program folder that is itself a link,
 * as earlier versions made `antigravity-cli`, leads to the account's own
 * folder and is left alone, so the account's sign-in is never reached.
 * Never throws: a file it could not remove stays for a later call.
 */
export async function removeCrewSignIns(recordDir: string): Promise<string[]> {
  const home = join(recordDir, CREW_HOME_NAME);
  const folder = join(home, ANTIGRAVITY_APP_DATA_DIR_NAME);
  let names: string[];
  try {
    if (!(await realFolder(folder)) || !(await realFolder(home))) return [];
    names = await readdir(folder);
  } catch (caught) {
    if (!isGone(caught)) console.warn(`[antigravity] could not read ${folder}:`, caught);
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    const recordName = [CREW_HOME_NAME, ANTIGRAVITY_APP_DATA_DIR_NAME, name].join("/");
    if (!isCrewSignIn(recordName)) continue;
    const path = join(folder, name);
    try {
      if ((await lstat(path)).isDirectory()) continue;
      await rm(path, { force: true });
      removed.push(recordName);
    } catch (caught) {
      if (!isGone(caught)) console.warn(`[antigravity] could not remove ${path}:`, caught);
    }
  }
  return removed;
}

/** A folder as it stands, never through a link: `lstat` reads a link as no folder. */
async function realFolder(path: string): Promise<boolean> {
  return (await lstat(path)).isDirectory();
}

function isGone(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
