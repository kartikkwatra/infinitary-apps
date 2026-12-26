import { MOVED_PROJECT_REMOTES, type MovedProject } from "@shared/homeMove";
import { configValues, git, taskRemoteName } from "../workspace/git";

/**
 * A repository's objects as git counts them, packed and loose, which is
 * about what its bundle holds; 0 for a folder that is not one or does not answer.
 */
export async function packedSize(path: string): Promise<number> {
  let counted: string;
  try {
    counted = await git(path, ["count-objects", "-v"], { timeoutMs: 10_000 });
  } catch {
    return 0;
  }
  let kib = 0;
  for (const line of counted.split("\n")) {
    const [key, value] = line.split(":").map((part) => part.trim());
    if (key === "size" || key === "size-pack") kib += Number(value) || 0;
  }
  return kib * 1024;
}

/**
 * The remotes a move carries, in the order it sends them: origin first, which
 * a takeover clones from, then the project's own remotes, then the app's task
 * remotes (`taskRemoteName`), each kept in the order given, up to what a
 * destination reads. `git remote` lists names sorted, and every
 * `infinitary-<branch>` sorts before origin, so the first names git lists can
 * all be task remotes. A person's own remote named like one waits with them.
 */
export function carriedRemoteNames(names: readonly string[]): string[] {
  const task = (name: string) => name.startsWith(taskRemoteName(""));
  return [
    ...names.filter((name) => name === "origin"),
    ...names.filter((name) => name !== "origin" && !task(name)),
    ...names.filter((name) => name !== "origin" && task(name)),
  ].slice(0, MOVED_PROJECT_REMOTES);
}

/** A repository's remotes, or null for a folder that is not one. */
export async function readRemotes(path: string): Promise<MovedProject["remotes"] | null> {
  try {
    await git(path, ["rev-parse", "--git-dir"], { timeoutMs: 10_000 });
  } catch {
    return null;
  }
  const names = (await git(path, ["remote"], { timeoutMs: 10_000 }).catch(() => ""))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const remotes: MovedProject["remotes"] = [];
  for (const name of carriedRemoteNames(names)) {
    // The address as saved, never as a url.<base>.insteadOf rule rewrites it,
    // which `git remote get-url` applies: the new home compares the folder's
    // saved address with the project's and asks when they differ. A remote
    // kept outside the config (.git/remotes) has only get-url's reading.
    const saved = (
      await git(path, ["config", "--get-all", `remote.${name}.url`], { timeoutMs: 10_000 }).catch(
        () => "",
      )
    )
      .split("\n")[0]
      ?.trim();
    const url =
      saved ||
      (await git(path, ["remote", "get-url", name], { timeoutMs: 10_000 }).catch(() => "")).trim();
    // The branch the remote's HEAD names, which a bundle can only carry as a commit.
    const head = (
      await git(path, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${name}/HEAD`], {
        timeoutMs: 10_000,
      }).catch(() => "")
    ).trim();
    const branch = head.startsWith(`${name}/`) ? head.slice(name.length + 1) : "";
    // The folder's own lines: a push address in the person's global config stays in it.
    const pushUrls = (
      await configValues(path, ["--local"], `remote.${name}.pushurl`).catch(() => [])
    ).slice(0, 32);
    const managedPush = name === "origin" ? await managedPushOf(path) : undefined;
    if (url)
      remotes.push({
        name,
        url,
        ...(branch ? { head: branch } : {}),
        ...(pushUrls.length ? { pushUrls } : {}),
        ...(managedPush ? { managedPush } : {}),
      });
  }
  return remotes;
}

/**
 * The contribution push the app set on origin (`setManagedOriginPush`) with
 * the lines it replaced; none when unset, or when what it replaced cannot be
 * read: `clearManagedOriginPush` refuses such a folder, so only its push
 * address crosses.
 */
async function managedPushOf(
  path: string,
): Promise<MovedProject["remotes"][number]["managedPush"]> {
  const read = async (key: string) =>
    (await configValues(path, ["--local"], key).catch(() => []))[0];
  const push = await read("infinitary.contributionPush");
  if (!push) return undefined;
  let previous: unknown;
  try {
    previous = JSON.parse((await read("infinitary.contributionPushPrevious")) ?? "[]");
  } catch {
    return undefined;
  }
  if (!Array.isArray(previous) || previous.some((value) => typeof value !== "string"))
    return undefined;
  return { push, previous: previous.slice(0, 32) };
}
