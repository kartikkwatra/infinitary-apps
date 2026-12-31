import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanGitEnv } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";

/**
 * The app's own git runs no hooks, and a Git LFS project it clones stays
 * clean (#2226). Git LFS writes four hook scripts wherever `core.hooksPath`
 * points whenever it fills in a file, so the place that turns hooks off must
 * be one it cannot write to: a folder it can write to leaves the scripts in
 * the project, or hands Git hooks to run.
 *
 * Real git and Git LFS, with no network. The same file runs on Windows
 * (.github/windows-tests/lfs-hooks-off.yml), where `/dev/null` is an
 * ordinary folder path to Git LFS.
 */

// Integration budget (docs/test-cohorts.md): about ten gits and four Git LFS
// runs, and a Windows git starts several times slower than a Mac's.
const TIMEOUT_MS = 120_000;

const hasLfs = (() => {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "ignore", env: cleanGitEnv() });
    return true;
  } catch {
    return false;
  }
})();

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A project with one Git LFS file, under git settings of the test's own. */
async function lfsProject(): Promise<{ holder: string; project: string }> {
  const holder = scratchDir("infinitary-hooks-off-");
  const settings = join(holder, "gitconfig");
  writeFileSync(
    settings,
    [
      "[user]",
      "\tname = Example contributor",
      "\temail = contributor@example.invalid",
      '[filter "lfs"]',
      "\tclean = git-lfs clean -- %f",
      "\tsmudge = git-lfs smudge -- %f",
      "\tprocess = git-lfs filter-process",
      "\trequired = true",
      "",
    ].join("\n"),
  );
  vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  const project = join(holder, "project");
  mkdirSync(project);
  await git(project, ["init", "-q", "-b", "main"]);
  writeFileSync(join(project, ".gitattributes"), "*.psd filter=lfs diff=lfs merge=lfs -text\n");
  writeFileSync(join(project, "art.psd"), "the picture itself\n");
  await git(project, ["add", ".gitattributes", "art.psd"]);
  await git(project, ["commit", "-q", "-m", "feat: art"]);
  return { holder, project };
}

// Git for Windows brings Git LFS, so Windows never skips this without a word.
describe.runIf(hasLfs || process.platform === "win32")("a Git LFS project the app clones", () => {
  it(
    "has its files, nothing untracked, and no hook run",
    async () => {
      const { holder, project } = await lfsProject();
      const clone = join(holder, "clone");
      const trace = join(holder, "trace.txt");
      const traced = { env: { GIT_TRACE: trace } };

      await git(holder, ["clone", "-q", project, clone], traced);
      await git(clone, ["checkout", "-q", "-b", "work"], traced);

      // Git LFS filled the file in, which is when it writes its hooks.
      expect(await git(clone, ["show", "HEAD:art.psd"])).toMatch(/^version https:\/\/git-lfs/);
      expect(readFileSync(join(clone, "art.psd"), "utf8")).toBe("the picture itself\n");
      expect(await git(clone, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
      const ran = readFileSync(trace, "utf8");
      expect(ran).toContain("filter-process");
      expect(ran).not.toContain("post-checkout");
    },
    TIMEOUT_MS,
  );
});
