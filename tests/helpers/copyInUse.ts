import { accessSync, chmodSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { onTestFinished, vi } from "vitest";
import { hostEnv } from "../../src/core/hostEnv";
import { startProgram } from "../../src/core/programThread";
import { git } from "../../src/core/workspace/git";
import { scratchDir } from "./scratchDirs";

// A Windows check machine names its temporary folder by a short name
// (`RUNNER~1`), while git answers with the long one, so the app would read no
// throwaway repository there as its own folder. Set as this file loads,
// before a test makes one.
if (process.platform === "win32")
  process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());

/**
 * Puts a working copy in use, so the system refuses to move it out of its
 * path while every file in it can still be deleted (#3565). On Windows a
 * program works in it, which is the report's own case. macOS and Linux move
 * a folder whatever stands in it, so there the folder that holds the copy
 * stops taking changes, which refuses the same rename and nothing else.
 * Answers how to free it, once the program has ended.
 */
export async function holdCopy(cwd: string): Promise<() => Promise<void>> {
  const free = process.platform === "win32" ? await standIn(cwd) : holdParent(cwd);
  onTestFinished(free);
  return free;
}

function holdParent(cwd: string): () => Promise<void> {
  chmodSync(dirname(cwd), 0o555);
  return async () => chmodSync(dirname(cwd), 0o755);
}

/**
 * Starts on the programs' thread, as the app's gits do. Windows gives a new program every pipe
 * another thread of this process is starting one with, so one started here beside a git would hold
 * that git's output open, and the app would wait for the git's end until this program ended.
 */
async function standIn(cwd: string): Promise<() => Promise<void>> {
  const here = join(scratchDir("infinitary-copy-in-use-"), "here");
  const program = startProgram({
    file: process.execPath,
    args: [
      "-e",
      "process.chdir(process.argv[1]); require('node:fs').writeFileSync(process.argv[2], ''); setInterval(() => {}, 1000)",
      cwd,
      here,
    ],
    env: hostEnv(),
    maxBuffer: 1024 * 1024,
  });
  const early = program.ended.then(({ code, stderr, error }) => {
    throw new Error(`The program in the copy ended early (${code}): ${stderr}`, { cause: error });
  });
  await Promise.race([vi.waitFor(() => accessSync(here), { timeout: 30_000 }), early]);
  return async () => {
    program.stop();
    await program.ended;
  };
}

/** Everything a retirement could take from a copy: each file but git's own with its text, and what is checked out. */
export async function copyWhole(cwd: string) {
  const files = readdirSync(cwd, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(cwd, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter((file) => !file.startsWith(".git/"))
    .sort();
  return {
    files: Object.fromEntries(files.map((file) => [file, readFileSync(join(cwd, file), "utf8")])),
    branch: await git(cwd, ["symbolic-ref", "HEAD"]),
    status: await git(cwd, ["status", "--porcelain", "--ignored"]),
  };
}
