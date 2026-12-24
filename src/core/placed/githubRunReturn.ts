import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

/**
 * The files a run sent to GitHub brings back. A file changed here since the
 * run was sent is never replaced: GitHub's version goes beside the log.
 */

/** Each file and link at or under `paths`, relative to `root`, by its content and mode. */
export async function fingerprints(root: string, paths: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const visit = async (path: string) => {
    const info = await lstat(join(root, path)).catch(() => undefined);
    if (info?.isDirectory()) {
      for (const name of await readdir(join(root, path)))
        if (name !== ".git") await visit(path ? `${path}/${name}` : name);
      return;
    }
    const print = await fingerprint(join(root, path));
    if (print !== undefined) found.set(path, print);
  };
  for (const path of paths) await visit(path);
  return found;
}

async function fingerprint(file: string): Promise<string | undefined> {
  const info = await lstat(file).catch(() => undefined);
  if (!info) return undefined;
  if (info.isSymbolicLink()) return `link:${await readlink(file)}`;
  if (!info.isFile()) return "other";
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return `file:${info.mode & 0o111 ? "x" : ""}:${hash.digest("hex")}`;
}

/**
 * Puts what `staging` holds into `top`. Answers the paths left as they are
 * here, whose returned versions are copied under `kept`.
 */
export async function takeOutputs(
  top: string,
  staging: string,
  before: ReadonlyMap<string, string>,
  kept: string,
): Promise<string[]> {
  const left: string[] = [];
  const root = await realpath(top);
  const inside = (path: string) => path === root || path.startsWith(`${root}${sep}`);
  for (const [path, returned] of await fingerprints(staging, [""])) {
    const source = join(staging, path);
    const target = join(root, path);
    if (returned === "other") continue;
    if (returned.startsWith("link:")) {
      if (!inside(resolve(dirname(target), returned.slice("link:".length)))) continue;
    }
    const here = await fingerprint(target);
    if (here === returned) continue;
    // A link on the way could lead the file out of the checkout.
    if (here === before.get(path) && inside(await nearestReal(dirname(target))))
      if (await place(source, target, returned)) continue;
    left.push(path);
    const copy = join(kept, path);
    await mkdir(dirname(copy), { recursive: true });
    await place(source, copy, returned);
  }
  return left;
}

async function nearestReal(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const up = dirname(path);
    return up === path || relative(up, path) === "" ? path : nearestReal(up);
  }
}

async function place(source: string, target: string, print: string): Promise<boolean> {
  const next = `${target}.infinitary-returned`;
  try {
    await mkdir(dirname(target), { recursive: true });
    await rm(next, { force: true });
    if (print.startsWith("link:")) await symlink(print.slice("link:".length), next);
    else {
      await copyFile(source, next);
      await chmod(next, (await lstat(source)).mode & 0o777);
    }
    await rename(next, target);
    return true;
  } catch {
    await rm(next, { force: true });
    return false;
  }
}
