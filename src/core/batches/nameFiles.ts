import type { BatchNameWait } from "@shared/batchNames";
import { git } from "../workspace/git";
import { fetchDefault } from "./combine";
import type { NameFilesOn } from "./nameRules";

/**
 * Which of a project's files name its batch branches (docs/forge.md, "A new name waits for the
 * checks"), read from the commits themselves, never from a folder someone works in.
 */

/** The folders and files that checks and their rules live in, on the hosts and services a batch runs on. */
const CHECK_FOLDERS = /^\.(?:github|circleci|buildkite|gitlab)\//;
const CHECK_FILES =
  /(?:^|\/)(?:\.gitlab-ci\.yml|bitbucket-pipelines\.yml|azure-pipelines\.yml|Jenkinsfile)$/;

export function isCheckFile(path: string): boolean {
  return CHECK_FOLDERS.test(path) || CHECK_FILES.test(path);
}

/**
 * `name` as an extended regular expression finds it in a rule: any backslashes may stand before a
 * mark, since a rule written as a pattern escapes its slashes, as `infinitary-batch\/` does.
 */
function written(name: string): string {
  return [...name]
    .map((char) => {
      if (/[\p{L}\p{N}_]/u.test(char)) return char;
      return `\\\\*${/[-/ #%&,:;<=>@!"'`~]/.test(char) ? char : `[${char}]`}`;
    })
    .join("");
}

/** Where a name may start: never inside a longer word, as in `my-infinitary-batch/`. */
const STARTS = "(^|[^[:alnum:]_-])";

/** The files of `commit` that name each of `names`. One that another of them starts with is found only where that one is not. */
export async function filesNaming(
  repoDir: string,
  commit: string,
  names: readonly string[],
): Promise<Map<string, Set<string>>> {
  const found = new Map(names.map((name) => [name, new Set<string>()]));
  // Git gives the longest match at a place, so `acme/batch-` is never read as `acme/` there.
  const pattern = `${STARTS}(${names.map(written).join("|")})`;
  const out = await git(
    repoDir,
    [
      "grep",
      "--no-color",
      "--no-line-number",
      "--no-column",
      "--no-recurse-submodules",
      "-oIzE",
      "-e",
      pattern,
      commit,
      "--",
    ],
    { trim: false },
  ).catch((caught: unknown) => {
    // git ends with 1 where it read every file and found none; anything else is no answer.
    if ((caught as { code?: unknown }).code === 1) return "";
    throw caught;
  });
  for (const row of out.split("\n")) {
    const cut = row.indexOf("\0");
    if (cut < 0) continue;
    const path = row.slice(commit.length + 1, cut);
    const match = row.slice(cut + 1).replaceAll("\\", "");
    const name = [...names]
      .sort((a, b) => b.length - a.length)
      .find((one) => match.endsWith(one) && match.length - one.length <= 1);
    if (name) found.get(name)?.add(path);
  }
  return found;
}

/** Which of `paths` are files of `commit`. */
async function filesThere(repoDir: string, commit: string, paths: readonly string[]) {
  if (!paths.length) return [];
  const listed = await git(repoDir, ["ls-tree", "-r", "-z", "--name-only", commit, "--", ...paths]);
  const there = new Set(listed.split("\0"));
  return paths.filter((path) => there.has(path));
}

/** The files of one branch at `commit`, for a change from `before` to `name`. */
export async function readNameFiles(input: {
  repoDir: string;
  branch: string;
  commit: string;
  before: string;
  name: string;
  /** Check files to look for though they name neither. */
  listed?: BatchNameWait["listed"];
}): Promise<NameFilesOn> {
  const { repoDir, branch, commit, before, name, listed } = input;
  const naming = await filesNaming(repoDir, commit, [before, name]);
  const old = [...(naming.get(before) ?? [])].sort();
  return {
    branch,
    commit,
    checksOld: old.filter(isCheckFile),
    othersOld: old.filter((path) => !isCheckFile(path)),
    checksNew: [...(naming.get(name) ?? [])].filter(isCheckFile).sort(),
    there: await filesThere(repoDir, commit, listed?.[branch] ?? []),
  };
}

/** Its own refs in the project's clone, so a read here never moves one a combine beside it reads. */
const NAMES_REF = "refs/infinitary/batch-names";

/**
 * The branch batches go into and the host's default one, whose copy of some rules is the one that
 * runs, each fetched and read. `at` is the commit a new batch was combined onto.
 */
export async function readProjectNameFiles(input: {
  repoDir: string;
  remote: string | undefined;
  into: string;
  defaultBranch: string;
  at?: string;
  before: string;
  name: string;
  listed?: BatchNameWait["listed"];
}): Promise<NameFilesOn[]> {
  const { repoDir, remote, into, defaultBranch, at, before, name, listed } = input;
  const read: NameFilesOn[] = [];
  for (const branch of new Set([into, defaultBranch])) {
    const commit =
      branch === into && at
        ? at
        : await fetchDefault({
            repoDir,
            defaultBranch: branch,
            ref: `${NAMES_REF}/${branch === into ? "into" : "default"}`,
            ...(remote ? { remote } : {}),
          });
    read.push(
      await readNameFiles({ repoDir, branch, commit, before, name, ...(listed ? { listed } : {}) }),
    );
  }
  return read;
}
