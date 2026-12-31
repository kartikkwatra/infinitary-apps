import { git, REMOTE_TIMEOUT_MS } from "./git";

const UNPROMPTED = { timeoutMs: REMOTE_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: "0" } };

async function hasOrigin(path: string): Promise<boolean> {
  const remotes = await git(path, ["remote"]);
  return remotes.split("\n").some((remote) => remote.trim() === "origin");
}

/**
 * Every branch where the project lives, by name, read where `branchWhereProjectLives` asks for
 * one.
 */
export async function branchesWhereProjectLives(path: string): Promise<string[]> {
  const listed = (await hasOrigin(path))
    ? await git(path, ["ls-remote", "--heads", "--", "origin"], UNPROMPTED)
    : await git(path, ["for-each-ref", "--format=%(objectname)%09%(refname)", "refs/heads"]);
  return listed.split("\n").flatMap((row) => {
    const ref = row.split("\t")[1];
    return ref ? [ref.slice("refs/heads/".length)] : [];
  });
}

/**
 * Whether `branch` is a branch where the project lives: on origin, asked
 * without prompting, or in the folder itself for a project kept only on
 * this computer. The project's working branch and a task's own branch are
 * both refused when this answers false. `inFolder` reads the folder even
 * beside an origin, for work a local merge puts in: that merge moves only a
 * branch the folder holds.
 */
export async function branchWhereProjectLives(
  path: string,
  branch: string,
  inFolder = false,
): Promise<boolean> {
  if (!inFolder && (await hasOrigin(path))) return (await originHead(path, branch)) !== undefined;
  return git(path, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}

/** The commit origin's `branch` stands at, or undefined when origin has no such branch. */
async function originHead(path: string, branch: string): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`;
  const listing = await git(path, ["ls-remote", "--heads", "--", "origin", ref], UNPROMPTED);
  // ls-remote matches a name by its tail, so refs/heads/x also lists refs/heads/refs/heads/x.
  return listing
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, name]) => name === ref)?.[0];
}

/** The commit `branch` stands at where the project lives, with that commit in the folder, and whether that is origin; `inFolder` as `branchWhereProjectLives` reads it. */
export async function commitWhereProjectLives(
  path: string,
  branch: string,
  inFolder = false,
): Promise<{ commit: string; remote: boolean }> {
  if (inFolder || !(await hasOrigin(path)))
    return {
      commit: await git(path, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]),
      remote: false,
    };
  const commit = await originHead(path, branch);
  // i18n-exempt: an error quoted to the first mate's tool, never shown to a person
  if (!commit) throw new Error(`${branch} is not where the project lives`);
  // An empty refmap leaves refs/remotes/origin alone, which the app's other fetches move one at a time.
  await git(
    path,
    ["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", `refs/heads/${branch}`],
    UNPROMPTED,
  );
  return { commit, remote: true };
}

/** Creates `branch` in the folder at `commit`; one already there is refused, never moved. */
export async function makeLocalBranch(path: string, branch: string, commit: string): Promise<void> {
  await git(path, ["update-ref", `refs/heads/${branch}`, commit, "0".repeat(commit.length)]);
}
