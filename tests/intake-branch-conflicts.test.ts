import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { cleanGitEnv } from "./helpers/gitHttpHost";
import { scratchDir } from "./helpers/scratchDirs";

// Outside reviews share scripts/intake/branch-conflicts.sh. INF-21979 found
// that its first version left 48,000 loose files of trial merges in the git
// folder every worktree shares, and 4,372 refs after a ref lock it could not
// take. The task that moved it here (INF-21997) asked that neither lands there
// again on any exit.

const SCRIPT = resolve("scripts/intake/branch-conflicts.sh");
const FILE = "src/crew list.ts";

/**
 * An origin holding pull request 7 and three crew branches, and a clone of it
 * standing in for the project's shared folder. The clone holds no copy of the
 * pull request, which a review's first scan is the first to fetch.
 */
function project() {
  const root = scratchDir("infinitary-branch-conflicts-");
  const work = join(root, "work");
  const temp = join(root, "temp");
  const settings = join(root, "gitconfig");
  mkdirSync(temp);
  writeFileSync(settings, "");
  const env = {
    ...cleanGitEnv(),
    GIT_CONFIG_GLOBAL: settings,
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Intake Test",
    GIT_AUTHOR_EMAIL: "intake-test@example.com",
    GIT_COMMITTER_NAME: "Intake Test",
    GIT_COMMITTER_EMAIL: "intake-test@example.com",
    TMPDIR: temp,
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(root, "init", "-q", "-b", "main", "author");
  const author = join(root, "author");
  mkdirSync(join(author, "src"));
  const commit = (branch: string, file: string, text: string) => {
    if (branch !== "main") git(author, "checkout", "-q", "-b", branch, "main");
    writeFileSync(join(author, file), text);
    git(author, "add", ".");
    git(author, "commit", "-q", "-m", `fix: ${branch}`);
  };
  commit("main", FILE, "first\nsecond\nthird\nfourth\n");
  commit("pull", FILE, "first\nthe pull request's\nthird\nfourth\n");
  commit("inf/same-line", FILE, "first\nthe crew's\nthird\nfourth\n");
  commit("inf/other-line", FILE, "first\nsecond\nthird\nfourth, longer\n");
  commit("inf/other-file", "notes.txt", "a note\n");
  git(author, "push", "-q", "../origin.git", "--all");
  git(author, "push", "-q", "../origin.git", "pull:refs/pull/7/head");
  git(root, "clone", "-q", "origin.git", "work");

  const args = [join(root, "out"), "7", "3", FILE];
  return {
    root,
    work,
    args,
    options: { cwd: work, env },
    run: () => spawnSync(SCRIPT, args, { cwd: work, env, encoding: "utf8" }),
    /** Merges every file both sides changed by `command`, as a person's own git settings can. */
    mergeWith: (command: string) => {
      writeFileSync(join(root, "attributes"), "*.ts merge=trial\n");
      git(work, "config", "--global", "core.attributesFile", join(root, "attributes"));
      git(work, "config", "--global", "merge.trial.driver", command);
    },
    left: () => ({
      objects: git(work, "count-objects").trim(),
      refs: git(work, "for-each-ref"),
      temp: readdirSync(temp),
    }),
  };
}

/** The script's lines without each one's date, which the fixture's clock sets. */
const branches = (stdout: string) =>
  stdout
    .trim()
    .split("\n")
    .map((line) => line.replace(/^\S+ \S+ \S+ /, ""));

it("lists each branch that edits the file and leaves nothing in the git folder", () => {
  const { run, left } = project();
  const before = left();
  const result = run();
  expect(result.stderr).toBe("");
  expect(branches(result.stdout).sort()).toEqual([
    `inf/other-line: ${FILE} || conflicts: none`,
    `inf/same-line: ${FILE} || conflicts: ${FILE}`,
  ]);
  expect(result.status).toBe(0);
  expect(left()).toEqual(before);
});

it("never calls a merge git could not try a clean one", () => {
  const { run, mergeWith } = project();
  mergeWith("exit 200");
  expect(run().stdout).toMatch(/inf\/other-line: .* conflicts: unknown, git merge-tree failed/);
});

it("needs no ref lock of the project's folder", () => {
  const { work, run, left } = project();
  const before = left();
  writeFileSync(join(work, ".git/packed-refs.lock"), "");
  expect(run().status).toBe(0);
  expect(left()).toEqual(before);
});

it("stops its merges and cleans up when it is stopped halfway", async () => {
  const { args, options, root, mergeWith, left } = project();
  const before = left();
  const merging = join(root, "merging");
  mergeWith(`touch '${merging}'; exec sleep 60`);
  const scan = spawn(SCRIPT, args, { ...options, stdio: "ignore" });
  const ended = new Promise((done) => scan.once("exit", done));
  await vi.waitFor(() => expect(existsSync(merging)).toBe(true), { timeout: 10_000 });
  scan.kill("SIGTERM");
  expect(await ended).toBe(143);
  expect(left()).toEqual(before);
}, 20_000);
