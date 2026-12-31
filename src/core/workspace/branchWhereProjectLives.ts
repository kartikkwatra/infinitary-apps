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
 * both refused when this answers false.
 */
export async function branchWhereProjectLives(path: string, branch: string): Promise<boolean> {
  if (await hasOrigin(path))
    return (
      (await git(
        path,
        ["ls-remote", "--heads", "--", "origin", `refs/heads/${branch}`],
        UNPROMPTED,
      )) !== ""
    );
  return git(path, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}
