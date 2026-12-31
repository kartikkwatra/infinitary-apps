import { git } from "./git";

/** Those of `commits` that are in this clone. */
export async function readableCommits(
  repoDir: string,
  commits: readonly string[],
): Promise<string[]> {
  if (!commits.length) return [];
  return (await git(repoDir, ["rev-list", "--ignore-missing", "--no-walk", ...commits]))
    .split("\n")
    .filter(Boolean);
}

/**
 * Which of `commits` are part of `at`, in one walk however many there are. A
 * commit that is not here reads as no part of it.
 */
export async function heldIn(
  repoDir: string,
  commits: readonly string[],
  at: string,
): Promise<Set<string>> {
  const here = await readableCommits(repoDir, commits);
  if (!here.length) return new Set();
  const outside = new Set((await git(repoDir, ["rev-list", ...here, `^${at}`])).split("\n"));
  return new Set(here.filter((commit) => !outside.has(commit)));
}

/**
 * Nearest recorded version the head builds on, excluding the head itself: of
 * two where neither builds on the other, the one named first. A project's
 * record names hundreds of versions, so the number of gits this starts never
 * grows with them.
 */
export async function nearestAncestor(
  repoDir: string,
  head: string,
  versions: readonly string[],
): Promise<string | undefined> {
  const held = await heldIn(
    repoDir,
    versions.filter((version) => version !== head),
    head,
  );
  const under = [...new Set(versions)].filter((version) => held.has(version));
  if (under.length < 2) return under[0];
  const buildsOn = await buildsOnAmong(repoDir, under);
  return under.reduce((nearest, version) => (buildsOn(version, nearest) ? version : nearest));
}

/** Says of any two of `commits` whether the first holds the second, from one read of the history between them. */
async function buildsOnAmong(
  repoDir: string,
  commits: readonly string[],
): Promise<(commit: string, older: string) => boolean> {
  // Every one of them holds `shared`, so the history below it says nothing about their order.
  const shared = await git(repoDir, ["merge-base", "--octopus", ...commits]).catch(
    (caught: unknown) => {
      // Git exits 1, with no words, where they share no history.
      if ((caught as { code?: unknown }).code === 1) return undefined;
      throw caught;
    },
  );
  const listed = await git(repoDir, [
    "rev-list",
    "--parents",
    ...commits,
    ...(shared ? [`^${shared}`] : []),
  ]);
  const parents = new Map(
    listed.split("\n").map((line) => {
      const [commit = "", ...on] = line.split(" ");
      return [commit, on] as const;
    }),
  );
  return (commit, older) => {
    if (older === shared) return true;
    const seen = new Set([commit]);
    for (const each of seen) {
      if (each === older) return true;
      for (const parent of parents.get(each) ?? []) seen.add(parent);
    }
    return false;
  };
}
