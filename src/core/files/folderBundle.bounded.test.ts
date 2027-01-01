import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderDigest } from "../../../tests/helpers/folderDigest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { routeGitHubThroughEndpoint } from "../../../tests/helpers/signedInGitRoute";
import { configureGitRoute } from "../hostEnv";
import { git } from "../workspace/git";
import { bundleFolder, landFolder, lookFolder } from "./folderBundle";

// Integration budget (docs/test-cohorts.md): every case runs real git on a folder, its bundle and its copy.
vi.setConfig({ testTimeout: 180_000 });

// The copy checks its files out under the home's own git settings, as any
// clone does: Git for Windows' system setting core.autocrlf writes CRLF where
// the folder holds LF, which is git's line-ending choice, not a changed file.
// With no system or global settings, a copy's bytes are git's alone.
beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv(
    "GIT_CONFIG_GLOBAL",
    join(scratchDir("infinitary-folder-bounded-config-"), "gitconfig"),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * The outside request's ask (INF-15297's approved plan, part folder-elsewhere),
 * as one rule: for every folder shape below, the copy has exactly the
 * folder's branches and tags at the same commits, the same checkout, and
 * every file git does not ignore as it is on disk, nothing staged; the
 * folder's ignored files stay out of it, and the folder is not written.
 *
 * Bound: a git folder on a branch, detached or with no commit yet, times
 * every set of the four ways a person leaves work uncommitted (an edit, a
 * new file, a deleted file, a new file staged), the ones a folder with no
 * commit can hold; and a folder without git, empty or holding files. Each
 * also holds an ignored file.
 */

const AUTHOR = ["-c", "user.name=Sam Rivera", "-c", "user.email=sam@example.com"];
const CHANGES = ["edit", "untracked", "delete", "staged"] as const;
type Change = (typeof CHANGES)[number];
type Head = "branch" | "detached" | "unborn" | "plain";

/** The files a person reads in a folder, `.git` and ignored ones aside: path to bytes. */
function files(dir: string, ignored: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, name.name);
      const key = relative(dir, full);
      if (key === ".git" || ignored.includes(key)) continue;
      if (name.isDirectory()) walk(full);
      else found[key] = readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return found;
}

async function folderOf(root: string, head: Head, changes: readonly Change[]): Promise<string> {
  const folder = join(root, "folder");
  mkdirSync(folder);
  writeFileSync(join(folder, ".gitignore"), "secret.env\n");
  writeFileSync(join(folder, "secret.env"), "KEY=kept-there\n");
  if (head === "plain") {
    if (changes.includes("untracked")) writeFileSync(join(folder, "notes.md"), "Open at six\n");
    return folder;
  }
  await git(folder, ["init", "-q", "-b", "main"]);
  if (head !== "unborn") {
    writeFileSync(join(folder, "menu.md"), "# Menu\n");
    writeFileSync(join(folder, "hours.md"), "7 to 3\n");
    await git(folder, ["add", "-A"]);
    await git(folder, [...AUTHOR, "commit", "-q", "-m", "chore: start"]);
    await git(folder, ["tag", "v1"]);
    await git(folder, ["switch", "-q", "-c", "idea"]);
    writeFileSync(join(folder, "idea.md"), "Rye\n");
    await git(folder, ["add", "-A"]);
    await git(folder, [...AUTHOR, "commit", "-q", "-m", "feat: an idea"]);
    await git(folder, ["switch", "-q", "main"]);
    if (head === "detached") await git(folder, ["switch", "-q", "--detach", "idea"]);
  }
  if (changes.includes("edit")) writeFileSync(join(folder, "menu.md"), "# Menu\n\nRye\n");
  if (changes.includes("delete")) rmSync(join(folder, "hours.md"));
  if (changes.includes("untracked")) writeFileSync(join(folder, "prices.md"), "Rye: 4\n");
  if (changes.includes("staged")) {
    writeFileSync(join(folder, "staged.md"), "Soon\n");
    await git(folder, ["add", "staged.md"]);
  }
  return folder;
}

function subsets<T>(items: readonly T[]): T[][] {
  const all: T[][] = [[]];
  for (const item of items) for (const some of all.slice()) all.push([...some, item]);
  return all;
}

const CASES: { head: Head; changes: Change[] }[] = [
  ...(["branch", "detached"] as const).flatMap((head) =>
    subsets(CHANGES).map((changes) => ({ head, changes })),
  ),
  ...subsets<Change>(["untracked", "staged"]).map((changes) => ({
    head: "unborn" as const,
    changes,
  })),
  ...subsets<Change>(["untracked"]).map((changes) => ({ head: "plain" as const, changes })),
];

async function refsOf(dir: string): Promise<string> {
  return git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]).catch(() => "");
}

it(`copies every folder shape back exactly and writes nothing into the folder (${CASES.length} cases)`, async () => {
  for (const { head, changes } of CASES) {
    const label = `${head} with ${changes.join(", ") || "nothing"} changed`;
    const root = scratchDir("infinitary-folder-bounded-");
    const folder = await folderOf(root, head, changes);
    const before = folderDigest(folder);
    const expected = {
      refs: head === "plain" ? null : await refsOf(folder),
      head:
        head === "plain"
          ? null
          : await git(folder, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => ""),
      branch: head === "branch" || head === "unborn" ? "main" : head === "plain" ? "main" : "",
      files: files(folder, ["secret.env"]),
    };

    const file = join(root, "folder.bundle");
    const { bundled, ...made } = await bundleFolder(folder, join(root, "work"), file);
    const copy = join(root, "copy");
    await landFolder(copy, made, bundled ? file : undefined, made.facts.remotes);

    expect(folderDigest(folder), label).toEqual(before);
    expect(files(copy, []), label).toEqual(expected.files);
    expect(
      await git(copy, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => ""),
      label,
    ).toBe(expected.branch);
    if (expected.refs !== null) {
      expect(await refsOf(copy), label).toBe(expected.refs);
      expect(await git(copy, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => ""), label).toBe(
        expected.head,
      );
      // Nothing staged: the index is the checkout's own.
      expect(await git(copy, ["diff", "--cached", "--name-only"]), label).toBe("");
    } else {
      // A folder without git arrives as its files committed, nothing left changed.
      expect(await git(copy, ["status", "--porcelain"]), label).toBe("");
    }
  }
});

/**
 * Outside issue 3643, as one rule: every remote a folder gives its copy and
 * its project has the address the folder's own settings hold, less a sign-in
 * written into it, whatever rules git would rewrite that address by to reach it.
 *
 * Bound: the ways below that a person's folder names a remote, all at once,
 * under every set of the rules git can hold for them: the app's own route to
 * a host it is signed in to, and a person's https to SSH, SSH to https, and
 * for pushes alone.
 */
const REMOTES: Record<string, { saved: string; kept: string }> = {
  origin: {
    saved: "https://github.com/bakery/site.git",
    kept: "https://github.com/bakery/site.git",
  },
  www: {
    saved: "https://www.github.com/bakery/site",
    kept: "https://www.github.com/bakery/site",
  },
  token: {
    saved: "https://sam:ghp_secret@github.com/bakery/site.git",
    kept: "https://github.com/bakery/site.git",
  },
  short: { saved: "git@github.com:bakery/site.git", kept: "git@github.com:bakery/site.git" },
  ssh: {
    saved: "ssh://git@github.com/bakery/site.git",
    kept: "ssh://git@github.com/bakery/site.git",
  },
  own: {
    saved: "https://git.bakery.example/site.git",
    kept: "https://git.bakery.example/site.git",
  },
};
const APP_ROUTE = "the app's route";
const PERSONS_RULES = [
  '[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n',
  '[url "https://github.com/"]\n\tinsteadOf = git@github.com:\n',
  '[url "git@github.com:"]\n\tpushInsteadOf = https://github.com/\n',
];
const RULE_SETS = subsets([APP_ROUTE, ...PERSONS_RULES]);

it(`gives every remote's address as the folder's settings hold it (${RULE_SETS.length} sets of rewrite rules)`, async () => {
  const folder = scratchDir("infinitary-folder-bounded-remotes-");
  await git(folder, ["init", "-q"]);
  const settings = join(folder, ".git", "config");
  for (const [name, { saved }] of Object.entries(REMOTES))
    appendFileSync(settings, `[remote "${name}"]\n\turl = ${saved}\n`);
  const withRemotes = readFileSync(settings, "utf8");
  for (const rules of RULE_SETS) {
    writeFileSync(settings, withRemotes + rules.filter((rule) => rule !== APP_ROUTE).join(""));
    if (rules.includes(APP_ROUTE)) routeGitHubThroughEndpoint();
    else configureGitRoute(undefined);

    const { remotes } = await lookFolder(folder);

    expect(Object.fromEntries(remotes.map(({ name, url }) => [name, url])), rules.join("")).toEqual(
      Object.fromEntries(Object.entries(REMOTES).map(([name, { kept }]) => [name, kept])),
    );
  }
});
