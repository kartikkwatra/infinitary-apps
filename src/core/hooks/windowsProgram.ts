import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { programFiles } from "../userBin";

/**
 * Whether a hook's command line can start on Windows (docs/hooks.md, "Where
 * it runs"). There the system shell is cmd.exe, which answers a program it
 * cannot find or start with exit code 1, the code a hook's own failure
 * gives, where sh answers 126 or 127; so the program is looked up as
 * cmd.exe would find it before the line runs. The line's last command is
 * the one looked up, since its exit code is the line's, as sh's 127 is
 * only when the last command could not start.
 */

/** cmd.exe's own commands, which no folder holds, each also before the characters that end its name. */
const CMD_COMMAND =
  /^(?:assoc|break|call|cd|chdir|cls|color|copy|date|del|dir|echo|endlocal|erase|exit|for|ftype|goto|if|md|mkdir|mklink|move|path|pause|popd|prompt|pushd|rd|rem|ren|rename|rmdir|set|setlocal|shift|start|time|title|type|ver|verify|vol)(?:$|[.:/\\+[\]])/i;

export type ProgramLook = {
  /** The folder the line runs in, which a relative path is read from; a name with no folder is never looked for there. */
  cwd: string;
  /** The environment the line runs with: its `PATH` and `PATHEXT`. */
  env: NodeJS.ProcessEnv;
  isFile?: (path: string) => Promise<boolean>;
};

/**
 * The program the line's last command names when cmd.exe would not find
 * it, or undefined when it is there, or when the line leaves it to cmd.exe:
 * one of cmd.exe's own commands, a name built from a variable, an escape or
 * a wildcard, a path relative to a drive's own folder, or a name or
 * relative path after another command.
 */
export async function missingWindowsProgram(
  line: string,
  look: ProgramLook,
): Promise<string | undefined> {
  const program = lastProgram(line);
  if (program === undefined) return undefined;
  const isFile = look.isFile ?? fileThere;
  for (const [dir, name] of places(program, look)) {
    const files = programFiles(dir, name, look.env, "win32");
    if ((await Promise.all(files.map(isFile))).some(Boolean)) return undefined;
  }
  return program;
}

/**
 * The program a hook with `args` starts, found on the search path alone as
 * `searchPathOnly` has a line's: undefined when it is not there. No shell
 * starts it, so Windows would look in the working copy first unless the
 * app's own environment says otherwise, and would add only these two
 * endings. A name with a folder is the file it says.
 */
export async function programOnSearchPath(
  name: string,
  look: Pick<ProgramLook, "env" | "isFile">,
): Promise<string | undefined> {
  if (/[\\/:]/.test(name)) return name;
  const isFile = look.isFile ?? fileThere;
  const endings = [...(win32.extname(name) === "" ? [] : [""]), ".com", ".exe"];
  for (const entry of fullEntries(look.env.PATH))
    for (const ending of endings) {
      const path = win32.join(entryFolder(entry), `${name}${ending}`);
      if (await isFile(path)) return path;
    }
  return undefined;
}

async function fileThere(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The folder an entry of the search path names, which quotes may hold. */
const entryFolder = (entry: string) => entry.replaceAll('"', "").trim();

/**
 * The search path's entries that are full paths; Windows reads any other
 * from the folder a program starts in. A quoted entry may hold a semicolon.
 */
const fullEntries = (path = "") =>
  (path.match(/(?:"[^"]*"?|[^";])+/g) ?? []).filter((entry) =>
    win32.isAbsolute(entryFolder(entry)),
  );

/**
 * The environment a hook runs with on Windows: a program named with no
 * folder comes from the search path alone, never from the crewmate's
 * working copy, which the crewmate writes.
 *
 * Windows looks in the folder a line runs in first, unless
 * `NoDefaultCurrentDirectoryInExePath` is set, to any value. The Claude SDK
 * sets it for the whole app as it loads; a hook does not rest on that. For
 * a program started with no shell, Windows reads the variable from the app's
 * own environment, never from this one.
 */
export function searchPathOnly(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    NoDefaultCurrentDirectoryInExePath: "1",
    PATH: fullEntries(env.PATH).join(win32.delimiter),
  };
}

/** Each folder and name cmd.exe looks for the program as under `searchPathOnly`: its own path, or the search path. */
function places(program: string, look: ProgramLook): [string, string][] {
  if (/[\\/:]/.test(program)) {
    const path = win32.resolve(look.cwd, program);
    return [[win32.dirname(path), win32.basename(path)]];
  }
  return fullEntries(look.env.PATH).map((entry) => [entryFolder(entry), program]);
}

/**
 * The program the line's last command names, its quotes taken off, or
 * undefined when cmd.exe decides it another way. After another command,
 * only an absolute path is looked up, since an earlier `cd` or `set PATH`
 * can change where a name or a relative path is found.
 */
function lastProgram(line: string): string | undefined {
  // `cmd.exe /c` runs a line only up to its first line break.
  const first = line.split(/[\r\n]/, 1)[0] ?? "";
  let start = 0;
  let quoted = false;
  for (let at = 0; at < first.length; at++) {
    const char = first[at];
    if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (char === "^") at++;
    else if (char === "&" || char === "|") start = at + 1;
  }
  // cmd.exe passes over these before a command's name: `@` hides its echo and `(` opens a group.
  const command = first.slice(start).replace(/^[\s@(;,=]+/, "");
  let program = "";
  quoted = false;
  for (const char of command) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && /[\s<>()&|,;=]/.test(char)) break;
    // A variable expands inside quotes too, and an escape or a wildcard leaves the name to cmd.exe.
    else if (/[%!*?]/.test(char) || (!quoted && char === "^")) return undefined;
    else program += char;
  }
  if (program === "" || program.startsWith(":") || CMD_COMMAND.test(program)) return undefined;
  const absolute = /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(program);
  if (program.includes(":") && !absolute) return undefined;
  if (start > 0 && !absolute) return undefined;
  return program;
}
