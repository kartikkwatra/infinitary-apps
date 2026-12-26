import { copyFile, lstat, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "../workspace/git";

/**
 * What a run sent to GitHub reads of the task's working copy and words
 * (docs/heavy-runs.md, "Running on GitHub"): the files as they stand, the
 * facts that keep a run here, and the folder of files that is scanned and sent.
 */

export const SENT_FILE_MAX_BYTES = 50 * 1024 * 1024;

// i18n-exempt: the first line of a Git LFS pointer file, searched for
const LFS_POINTER = "^version https://git-lfs\\.github\\.com/spec/";
/** A pointer file is a few lines; a longer file quoting its first line is not one. */
const LFS_POINTER_MAX_BYTES = 1024;
/** Git's mode for a submodule's entry. */
const GITLINK = "160000";

export type CopySnapshot = { tree: string } | { keeps: string };

/** A copy of the checkout's index, so the task's own index and files never change. */
async function withIndex<T>(
  top: string,
  work: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "infinitary-github-run-"));
  try {
    const index = join(folder, "index");
    const own = resolve(top, await git(top, ["rev-parse", "--git-path", "index"]));
    try {
      // Git reads a file's content again when its stat record is no older than the
      // index's time. A copy dated now would hide a same-size edit made in the second
      // the index was written, so the copy keeps that time, rounded down.
      const { mtimeMs } = await stat(own);
      await copyFile(own, index);
      const second = Math.floor(mtimeMs / 1000);
      await utimes(index, second, second);
    } catch (error) {
      // A repository with nothing added yet has no index.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return await work({
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: APP_GIT_NAME,
      GIT_AUTHOR_EMAIL: APP_GIT_EMAIL,
      GIT_COMMITTER_NAME: APP_GIT_NAME,
      GIT_COMMITTER_EMAIL: APP_GIT_EMAIL,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const nulList = (text: string) => text.split("\0").filter(Boolean);

async function indexEntries(top: string, env: Record<string, string>) {
  return nulList(await git(top, ["ls-files", "-z", "-s"], { env, trim: false })).map((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, object] = entry.slice(0, tab).split(" ");
    return { mode, object: object as string, path: entry.slice(tab + 1) };
  });
}

/**
 * Whether the folder is a repository of its own with a commit. Git run in a
 * submodule's empty folder answers for the repository around it.
 */
async function checkedOut(folder: string): Promise<boolean> {
  const real = await lstat(folder).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (!real || (await git(folder, ["rev-parse", "--show-prefix"])) !== "") return false;
  return git(folder, ["rev-parse", "-q", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );
}

/**
 * The working copy as a tree: tracked files as they stand with new, unignored
 * ones, in submodules too. Ignored files never enter it. `keeps` says why this
 * copy cannot go.
 *
 * A submodule's entry names the tree of its files as they stand, an object of
 * the submodule's repository, so the copy's tree changes with any file in it.
 */
export async function snapshotCopy(top: string): Promise<CopySnapshot> {
  return snapshotRepository(top, "");
}

/** `under` is the repository's path in the working copy, for the words of `keeps`. */
async function snapshotRepository(top: string, under: string): Promise<CopySnapshot> {
  return withIndex(top, async (env) => {
    const sent = nulList(
      await git(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        env,
        trim: false,
      }),
    );
    // Checked before anything is hashed into the repository.
    for (const path of sent) {
      const size = await lstat(join(top, path)).then(
        (info) => (info.isFile() ? info.size : 0),
        () => 0,
      );
      if (size > SENT_FILE_MAX_BYTES)
        // i18n-exempt: served to the crewmate by the load command
        return { keeps: `${JSON.stringify(under + path)} is over 50 MB` };
    }
    // Read before `add -A`, which records any repository inside the copy as a submodule's entry.
    const submodules = new Set(
      (await indexEntries(top, env))
        .filter((entry) => entry.mode === GITLINK)
        .map((entry) => entry.path),
    );
    for (const path of submodules)
      if (!(await checkedOut(join(top, path))))
        // i18n-exempt: served to the crewmate by the load command
        return { keeps: `${JSON.stringify(under + path)} is a submodule that is not checked out` };
    await git(top, ["add", "-A", "--", "."], { env });
    for (const path of submodules) {
      const inner = await snapshotRepository(join(top, path), `${under}${path}/`);
      if ("keeps" in inner) return inner;
      // Git never looks up the object a submodule's entry names.
      await git(top, ["update-index", "--cacheinfo", `${GITLINK},${inner.tree},${path}`], { env });
    }
    const tree = await git(top, ["write-tree"], { env });
    const entries = nulList(
      await git(top, ["ls-tree", "-r", "-z", "-l", tree], { env, trim: false }),
    ).map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, , object, size] = entry.slice(0, tab).split(/\s+/);
      return { mode, object, size: Number(size), path: entry.slice(tab + 1) };
    });
    const nested = entries.find((entry) => entry.mode === GITLINK && !submodules.has(entry.path));
    if (nested)
      return {
        // i18n-exempt: served to the crewmate by the load command
        keeps: `${JSON.stringify(under + nested.path)} is a repository inside the working copy, not a submodule`,
      };
    const small = entries.filter((entry) => entry.size < LFS_POINTER_MAX_BYTES);
    const pointers = await git(top, ["grep", "-I", "-l", "-z", "-e", LFS_POINTER, tree], {
      env,
      trim: false,
    }).catch(() => "");
    const pointed = new Set(nulList(pointers).map((name) => name.slice(tree.length + 1)));
    const pointer = small.find((entry) => pointed.has(entry.path));
    if (pointer)
      // i18n-exempt: served to the crewmate by the load command
      return { keeps: `${JSON.stringify(under + pointer.path)} is a large-file pointer` };
    return { tree };
  });
}

/** Writes the tree's files into `folder`: exactly what is scanned, and then sent. */
export async function exportTree(top: string, tree: string, folder: string): Promise<string[]> {
  return withIndex(top, async (env) => {
    await git(top, ["read-tree", tree], { env });
    await git(top, ["checkout-index", "-a", "-f", `--prefix=${folder}${sep}`], {
      env,
      timeoutMs: 5 * 60_000,
    });
    const files: string[] = [];
    for (const { mode, object, path } of await indexEntries(top, env)) {
      if (mode !== GITLINK) files.push(path);
      else
        for (const file of await exportTree(join(top, path), object, join(folder, path)))
          files.push(`${path}/${file}`);
    }
    return files;
  });
}

const inside = (folder: string, path: string): boolean => {
  const from = relative(folder, path);
  return from === "" || (!from.startsWith(`..${sep}`) && from !== ".." && !isAbsolute(from));
};

/**
 * The home-folder path outside the checkout an argument names, which the other
 * machine does not have. A relative one counts only when it exists here.
 */
export async function homePathOutside(
  argv: readonly string[],
  where: { home: string; top: string; cwd: string },
): Promise<string | undefined> {
  const exists = (path: string) =>
    lstat(path).then(
      () => true,
      () => false,
    );
  for (const arg of argv) {
    // Paths follow `=`, `:`, quotes and spaces inside one argument.
    for (const word of arg.split(/[\s'"=:,;()<>]+/)) {
      if (!word) continue;
      const home = word === "~" || word.startsWith("~/");
      const path = home
        ? join(where.home, word.slice(1))
        : isAbsolute(word)
          ? resolve(word)
          : word.includes("..")
            ? resolve(where.cwd, word)
            : undefined;
      if (!path || !inside(where.home, path) || inside(where.top, path)) continue;
      if (isAbsolute(word) || home || (await exists(path))) return path;
    }
  }
  return undefined;
}

export type Outputs = { outputs: string[] } | { invalid: string };

/** The folders and files to bring back, as paths under the checkout; `none` names nothing. */
export function declaredOutputs(bring: string, top: string, cwd: string): Outputs {
  if (bring === "none") return { outputs: [] };
  const outputs: string[] = [];
  for (const named of bring.split(":").filter(Boolean)) {
    const path = resolve(cwd, named);
    const under = relative(top, path);
    if (!under || !inside(top, path) || under.split(sep).includes(".git"))
      return {
        // i18n-exempt: served to the crewmate by the load command
        invalid: `${JSON.stringify(named)} is not a file or folder inside this working copy`,
      };
    outputs.push(under.split(sep).join("/"));
  }
  // i18n-exempt: served to the crewmate by the load command
  if (!outputs.length) return { invalid: "--bring needs paths, or none" };
  return { outputs };
}
