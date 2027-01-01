import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// The steps that read a branch merged onto main's current version
// (scripts/merged-onto-main.sh), run with real git: each case builds a scratch
// origin and clone, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 10_000 });

/**
 * INF-7820's weekly audit, the captain's pick "Run the release notes check
 * with main's current rules, not the branch's older copy": four changes passed
 * their own check and failed the batch on a docs page rule main gained after
 * they left it. The real step script runs in a scratch clone whose
 * scripts/release-notes.ts is a stand-in that prints which rules read which
 * notes and refuses what its rules refuse.
 *
 * INF-17641: held batch #2744's fix passed its branch check, which skipped
 * this step on a batch's version, and failed the batch's run on its own note.
 * Those cases run the real rules, on that fix's own two notes.
 */
describe("the release notes step (ci.yml)", () => {
  /** A stand-in for scripts/release-notes.ts: `rules` names it, `refuses` its rule. */
  const standIn = (rules: string, refuses: string) => `
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "release-notes", "changes");
const notes = readdirSync(dir).toSorted();
const refused = notes.filter((note) => (${refuses})(readFileSync(join(dir, note), "utf8")));
console.log("${rules} read " + notes.join(",") + " from " + process.argv.slice(2).join(" "));
if (refused.length > 0) {
  console.error("refused " + refused.join(","));
  process.exit(1);
}
`;
  const OLD_RULES = standIn("old rules", "() => false");
  const MAIN_RULES = standIn("main's rules", '(text) => !text.includes("pages")');
  /**
   * This repository's own scripts/release-notes.ts, reading the checkout it is
   * run from, and like it running nothing unless it is the program started.
   */
  const REAL_RULES = `
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
if (resolve(process.argv[1]) !== fileURLToPath(import.meta.url)) process.exit(0);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = [${JSON.stringify(join(root, "scripts/release-notes.ts"))}, ...process.argv.slice(2), "--repo", root];
process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
`;

  function scratch(rules = OLD_RULES, firstNote = "pages\n") {
    const dir = scratchDir("infinitary-release-notes-step-");
    // A linked temp folder, as macOS's own is.
    const linked = join(dir, "linked-temp");
    symlinkSync(dir, linked);
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: linked,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@localhost",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@localhost",
    };
    const work = join(dir, "work");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
    const commit = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(work, file, ".."), { recursive: true });
        writeFileSync(join(work, file), text);
      }
      git("add", "-A");
      git("commit", "-q", "-m", `change ${Object.keys(files).join(" ")}`);
    };
    const origin = join(dir, "origin.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env });
    execFileSync("git", ["clone", "-q", origin, work], { env });
    git("checkout", "-q", "-b", "main");
    commit({
      "package.json": '{ "type": "module" }\n',
      "scripts/release-notes.ts": rules,
      "release-notes/changes/first.json": firstNote,
      "shared.txt": "first\n",
    });
    const stepIn = (cwd: string, base: string) => {
      const run = spawnSync(
        "bash",
        [join(root, "scripts/release-notes-change.sh"), "origin/main", base],
        { cwd, env, encoding: "utf8" },
      );
      return { status: run.status, stdout: run.stdout.trim(), stderr: run.stderr.trim() };
    };
    /**
     * Pushes and fetches as the full checkout does, then runs the step at
     * HEAD, from the batch version given or from where the branch left main.
     */
    const step = (batch?: string) => {
      git("push", "-q", "--force", "--all", "origin");
      git("fetch", "-q", "--prune", "origin");
      return stepIn(work, batch ?? git("merge-base", "origin/main", "HEAD"));
    };
    // Each pushed object stays a file of its own, so one can be lost alone.
    const serve = { "uploadpack.allowFilter": "true", "receive.unpackLimit": "100000" };
    /**
     * Pushes main and HEAD's branch, then runs the step in a new clone that
     * leaves file contents on the origin, as a pushed branch's checkout does
     * (ci.yml). `lost` names a file version the origin no longer has.
     */
    const stepWithoutContents = (batch: string, lost?: string) => {
      for (const [key, value] of Object.entries(serve))
        execFileSync("git", ["config", key, value], { cwd: origin, env });
      const branch = git("branch", "--show-current");
      git("push", "-q", "origin", "main", branch);
      if (lost) rmSync(join(origin, "objects", lost.slice(0, 2), lost.slice(2)));
      const clone = mkdtempSync(join(dir, "clone-"));
      const from = ["--filter=blob:none", "--branch", branch, `file://${origin}`, clone];
      execFileSync("git", ["clone", "-q", ...from], { env });
      return stepIn(clone, batch);
    };
    return { git, commit, step, stepWithoutContents };
  }

  it("refuses a branch's note that main's newer rules refuse, reading main's notes beside the branch's", () => {
    const { git, commit, step } = scratch();
    git("checkout", "-q", "-b", "inf/left-early");
    commit({ "release-notes/changes/branch.json": "no docs page named\n" });
    git("checkout", "-q", "main");
    commit({
      "scripts/release-notes.ts": MAIN_RULES,
      "release-notes/changes/later.json": "pages\n",
    });
    git("checkout", "-q", "inf/left-early");
    const main = git("rev-parse", "main");
    expect(step()).toEqual({
      status: 1,
      stdout: "main's rules read branch.json,first.json,later.json from change --base origin/main",
      stderr: "refused branch.json",
    });
    // The merge was checked out beside the working copy and removed after.
    expect(git("status", "--porcelain")).toBe("");
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    commit({ "release-notes/changes/branch.json": "pages\n" });
    expect(step()).toMatchObject({
      status: 0,
      stdout: "main's rules read branch.json,first.json,later.json from change --base origin/main",
    });
    expect(git("rev-parse", "origin/main")).toBe(main);
  });

  it("reads a branch that does not merge onto main with its own rules, and says why", () => {
    const { git, commit, step } = scratch();
    const left = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "inf/conflicting");
    commit({
      "shared.txt": "branch\n",
      "release-notes/changes/branch.json": "no docs page named\n",
    });
    git("checkout", "-q", "main");
    commit({ "scripts/release-notes.ts": MAIN_RULES, "shared.txt": "main\n" });
    git("checkout", "-q", "inf/conflicting");
    const run = step();
    expect(run).toMatchObject({
      status: 0,
      stdout: expect.stringContaining(
        `old rules read branch.json,first.json from change --base ${left}`,
      ),
    });
    expect(run.stdout).toContain(
      "::notice title=Release notes::This branch does not merge onto origin/main",
    );
  });

  it("fails, rather than reading the branch alone, when git cannot write the merge", () => {
    const { git, commit, step } = scratch();
    commit({ "lines.txt": "1\n2\n3\n4\n5\n" });
    // Both sides change lines.txt, so the merge must read its version at the fork.
    const forked = git("rev-parse", "HEAD:lines.txt");
    git("checkout", "-q", "-b", "inf/unreadable");
    commit({ "lines.txt": "branch\n2\n3\n4\n5\n", "release-notes/changes/branch.json": "pages\n" });
    git("checkout", "-q", "main");
    commit({ "scripts/release-notes.ts": MAIN_RULES, "lines.txt": "1\n2\n3\n4\nmain\n" });
    git("checkout", "-q", "inf/unreadable");
    git("push", "-q", "--all", "origin");
    // A file the merge could not read, as a refused download of an older file is.
    rmSync(
      join(git("rev-parse", "--absolute-git-dir"), "objects", forked.slice(0, 2), forked.slice(2)),
    );
    const run = step();
    expect(run.status).toBe(128);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(
      "::error title=Release notes::git merge-tree failed with status 128, so the branch could not be read merged onto main; run the check again.",
    );
  });

  const exclusion = (id: string, reason: string) =>
    JSON.stringify({ entries: [], exclusions: [{ id, reason }] });
  const FIX_NOTE = "release-notes/changes/batch-2744-test-repairs.json";
  // The fix's exclusion as it passed its branch check at 518899ce2b9, and as
  // 484cd3ab4d1 shortened it once the batch's run had refused it.
  const REFUSED_REASON =
    "Test-only: the carry-on move tests' stand-in model list answers whether Persistent reasoning is chosen, the GitHub agents' replay starts its agents inside a GitHub job, the freeze journey's timed places stop their first mate before closing its record, the crash file journey fills the heap as the app writes an answer's value, and the Android crew summary test measures Arabic end labels over every row of their letters; no app behavior changes.";
  const SHORTENED_REASON =
    "Test-only: five checks catch up with the code around them (the carry-on move tests, the GitHub agents' replay, the crash file and freeze journeys, and the Android crew summary test in Arabic); no app behavior changes.";

  it.each([
    ["main's own rules when main gained commits since", true],
    ["the version's rules when main has not moved", false],
  ])("holds a held batch's fix to its own note, its commits read as one, by %s", (_name, moved) => {
    const { git, commit, step } = scratch(
      moved ? OLD_RULES : REAL_RULES,
      exclusion("first", "Tests only."),
    );
    git("checkout", "-q", "-b", "infinitary-batch/06100716");
    commit({
      "carried.txt": "a held change\n",
      "release-notes/changes/carry-on-moves.json": exclusion("carry-on-moves", "Tests only."),
    });
    const held = git("rev-parse", "HEAD");
    if (moved) {
      git("checkout", "-q", "main");
      commit({
        "scripts/release-notes.ts": REAL_RULES,
        "release-notes/changes/later.json": exclusion("later", "Tooling only."),
      });
    }
    git("checkout", "-q", "-b", "inf/repair-held-batch", held);
    commit({ "tests.txt": "one repair\n" });
    commit({ "tests.txt": "two repairs\n" });
    // A held change's note, or one main gained since, is no note of the fix's.
    expect(step(held)).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(
        "this change adds no file under release-notes/changes/ with a note or an exclusion.",
      ),
    });
    commit({ [FIX_NOTE]: exclusion("batch-2744-test-repairs", REFUSED_REASON) });
    expect(step(held)).toMatchObject({
      status: 1,
      stderr: `${FIX_NOTE}.exclusions[0].reason: expected non-empty text of at most 400 characters`,
    });
    commit({ [FIX_NOTE]: exclusion("batch-2744-test-repairs", SHORTENED_REASON) });
    expect(step(held)).toEqual({
      status: 0,
      stdout: `this change adds ${FIX_NOTE}, and the release-notes ledger is consistent`,
      stderr: "",
    });
  });

  /**
   * INF-23273's rebuild: its practice version and main had each merged the
   * same changes, so the two shared six merge bases, and the step died asking
   * GitHub for a docs/contract.json that git had made by merging those bases
   * with each other. Here main and the version each merge the same three
   * changes after an edit of their own, so no commit holds a page as the
   * changes alone make it. Each edits its own line of every page: git misses
   * only the pages it made whose ids start as one it looked up before, so one
   * page would show nothing, and these 32 fail the merge twice in a row under
   * git 2.54 to 2.56, which GitHub's Linux runners have; no other git fails it.
   */
  it("reads a branch in a clone without file contents when its batch's version shares several merge bases with main, and fails on a file version the origin lost", () => {
    const { git, commit, stepWithoutContents } = scratch(
      REAL_RULES,
      exclusion("first", "Tests only."),
    );
    const changes = ["change-1", "change-2", "change-3"];
    const pages = (edited?: string) =>
      Object.fromEntries(
        Array.from({ length: 32 }, (_, page) => [
          `pages/${page}.md`,
          ["main", "batch", ...changes]
            .map((line) => `${line} on page ${page}${line === edited ? ", edited" : ""}\n\n\n`)
            .join(""),
        ]),
      );
    commit(pages());
    for (const change of changes) {
      git("checkout", "-q", "-b", change, "main");
      commit(pages(change));
    }
    git("checkout", "-q", "-b", "infinitary-batch/practice", "main");
    commit(pages("batch"));
    git("checkout", "-q", "main");
    commit(pages("main"));
    for (const branch of ["main", "infinitary-batch/practice"]) {
      git("checkout", "-q", branch);
      for (const change of changes) git("merge", "-q", "--no-edit", change);
    }
    const version = git("rev-parse", "HEAD");
    expect(git("merge-base", "--all", "main", version).split("\n")).toHaveLength(3);
    git("checkout", "-q", "-b", "inf/told-rebuild");
    commit({ [FIX_NOTE]: exclusion("batch-2744-test-repairs", SHORTENED_REASON) });
    expect(stepWithoutContents(version)).toMatchObject({
      status: 0,
      stdout: `this change adds ${FIX_NOTE}, and the release-notes ledger is consistent`,
    });

    const lost = git("rev-parse", "main:pages/0.md");
    const run = stepWithoutContents(version, lost);
    expect(run).toMatchObject({ status: 128, stdout: "" });
    expect(run.stderr).toContain(`not our ref ${lost}`);
    expect(run.stderr).toContain(
      "::error title=Release notes::git merge-tree failed with status 128, so the branch could not be read merged onto main; run the check again.",
    );
  });

  it("reads a fix as it stands when its batch's version does not merge onto main, and says why", () => {
    const { git, commit, step } = scratch();
    git("checkout", "-q", "-b", "infinitary-batch/06100716");
    commit({ "shared.txt": "a held change\n" });
    const held = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    commit({ "scripts/release-notes.ts": MAIN_RULES, "shared.txt": "main\n" });
    git("checkout", "-q", "-b", "inf/repair-held-batch", held);
    commit({ "release-notes/changes/fix.json": "no docs page named\n" });
    expect(step(held)).toEqual({
      status: 0,
      stdout: [
        `::notice title=Release notes::The version this branch is built on, ${held}, does not merge onto origin/main without conflicts, so the branch is read as it stands.`,
        `old rules read first.json,fix.json from change --base ${held}`,
      ].join("\n"),
      stderr: "",
    });
  });
});

/**
 * INF-10199's velocity review, the captain's pick "check language words and
 * pages against main's current version": Vietnamese reached main while
 * changes that left main before it were in flight; each passed its own check
 * and held the batch three times on its missing words and pages. The real
 * step script runs in a scratch clone whose checks are
 * stand-ins: the catalog check refuses a word some language in
 * `languages.txt` lacks, and every check prints what it read.
 */
describe("the languages step (ci.yml)", () => {
  const CATALOG_CHECK = `
import { existsSync, readFileSync } from "node:fs";
const languages = readFileSync("languages.txt", "utf8").trim().split("\\n");
const words = readFileSync("words/en.txt", "utf8").trim().split("\\n");
if (process.argv[2] === "--compiled") {
  console.log("compiled " + languages.join(","));
  process.exit(0);
}
const missing = languages.flatMap((tag) => {
  const have = existsSync("words/" + tag + ".txt") ? readFileSync("words/" + tag + ".txt", "utf8") : "";
  return words.filter((word) => !have.includes(word)).map((word) => tag + " lacks " + word);
});
console.log("catalog read " + languages.join(","));
if (missing.length > 0) {
  console.error(missing.join("\\n"));
  process.exit(1);
}
`;
  const KEYBOARD_CHECK = `
import { existsSync } from "node:fs";
console.log("keyboard read " + (existsSync("node_modules/borrowed") ? "the working copy's packages" : "no packages"));
`;
  const PAGES_CHECK = `console.log("pages read " + process.argv.slice(2).join(" "));\n`;
  const RECORDS_CHECK = `console.log("records read " + process.argv.slice(2).join(" "));\n`;

  function scratch() {
    const dir = scratchDir("infinitary-languages-step-");
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@localhost",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@localhost",
    };
    const work = join(dir, "work");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
    const commit = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(work, file, ".."), { recursive: true });
        writeFileSync(join(work, file), text);
      }
      git("add", "-A");
      git("commit", "-q", "-m", `change ${Object.keys(files).join(" ")}`);
    };
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")], { env });
    execFileSync("git", ["clone", "-q", join(dir, "origin.git"), work], { env });
    git("checkout", "-q", "-b", "main");
    commit({
      ".gitignore": "node_modules\n",
      "package.json": '{ "type": "module" }\n',
      "scripts/generate-messages.ts": CATALOG_CHECK,
      "scripts/docs-site-keyboard.ts": KEYBOARD_CHECK,
      "scripts/docs-site-languages.ts": PAGES_CHECK,
      "scripts/generate-review-fingerprints.ts": RECORDS_CHECK,
      "languages.txt": "es\n",
      "words/en.txt": "Accounts\n",
      "words/es.txt": "Accounts (es)\n",
      "shared.txt": "first\n",
    });
    // The install the step runs after, which the merged checkout borrows.
    mkdirSync(join(work, "node_modules"));
    writeFileSync(join(work, "node_modules", "borrowed"), "");
    /** Pushes and fetches as the full checkout does, then runs the step at HEAD. */
    const step = () => {
      git("push", "-q", "--force", "--all", "origin");
      git("fetch", "-q", "--prune", "origin");
      const run = spawnSync("bash", [join(root, "scripts/languages-on-main.sh"), "origin/main"], {
        cwd: work,
        env,
        encoding: "utf8",
      });
      return { status: run.status, stdout: run.stdout.trim(), stderr: run.stderr.trim() };
    };
    return { git, commit, step };
  }

  it("refuses a branch's word that a language main gained after the branch left it lacks", () => {
    const { git, commit, step } = scratch();
    git("checkout", "-q", "-b", "inf/left-early");
    commit({
      "words/en.txt": "Accounts\nProjects\n",
      "words/es.txt": "Accounts (es)\nProjects (es)\n",
    });
    git("checkout", "-q", "main");
    commit({ "languages.txt": "es\nvi\n", "words/vi.txt": "Accounts (vi)\n" });
    git("checkout", "-q", "inf/left-early");
    const failed = step();
    expect(failed).toMatchObject({ status: 1, stderr: "vi lacks Projects" });
    expect(failed.stdout.split("\n")).toEqual([
      "Reading the branch merged onto origin/main: a failure below is a word or page main's languages need.",
      "compiled es,vi",
      "catalog read es,vi",
      // Every check runs past a failed one, so one run names everything to add.
      "keyboard read the working copy's packages",
      "pages read --check",
      "records read --check",
    ]);
    // The merge was checked out beside the working copy and removed after.
    expect(git("status", "--porcelain")).toBe("");
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    commit({ "words/vi.txt": "Projects (vi)\n" });
    expect(step()).toMatchObject({ status: 0, stderr: "" });
  });

  it("runs nothing more on a version that already holds main", () => {
    const { git, commit, step } = scratch();
    git("checkout", "-q", "-b", "inf/up-to-date");
    commit({ "words/en.txt": "Accounts\nProjects\n" });
    expect(step()).toEqual({
      status: 0,
      stdout: "This version holds origin/main, so pnpm check read its languages.",
      stderr: "",
    });
  });

  it("leaves a branch that does not merge onto main to its own check, and says why", () => {
    const { git, commit, step } = scratch();
    git("checkout", "-q", "-b", "inf/conflicting");
    commit({ "shared.txt": "branch\n", "words/en.txt": "Accounts\nProjects\n" });
    git("checkout", "-q", "main");
    commit({ "shared.txt": "main\n", "languages.txt": "es\nvi\n" });
    git("checkout", "-q", "inf/conflicting");
    const run = step();
    expect(run).toMatchObject({ status: 0, stderr: "" });
    expect(run.stdout).toBe(
      "::notice title=Languages on main::This branch does not merge onto origin/main without conflicts, so it is read as it stands; bring it up to date to read it with main's.",
    );
  });
});
