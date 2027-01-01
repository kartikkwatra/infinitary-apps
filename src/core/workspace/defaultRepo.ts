import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "./git";
import { clearOtherFormat, initRepository, type ObjectFormat } from "./objectFormat";
import { OLDER_SEEDED_REF, SEEDED_REF } from "./workspaceRefs";
import type { WorkspacePaths } from "./workspaceService";

/** The app-managed default workspace, the repository tasks tied to no project run in. */
export class DefaultRepo {
  private creatingDefaultRepo: Promise<string> | undefined;
  /** Set once this run has seen the default repository's first commit. */
  private defaultRepoReady = false;
  /** The object format this run last made or found the default repository in, when asked one. */
  private defaultRepoFormat: ObjectFormat | undefined;

  constructor(private readonly paths: Pick<WorkspacePaths, "defaultWorkspaceDir">) {}

  /**
   * Lazily creates the default local-only repo with an initial commit. Two
   * starts at once (a start runs behind the first mate's answer, INF-3060)
   * share one creation, so neither finds the other's half-made repository.
   * With `format`, the repository is in that object format, as a computer
   * that runs work keeps the home's commits in its own (`createDefaultRepo`).
   */
  ensureDefaultRepo(format?: ObjectFormat): Promise<string> {
    if (this.creatingDefaultRepo)
      return format
        ? this.creatingDefaultRepo.then(() => this.ensureDefaultRepo(format))
        : this.creatingDefaultRepo;
    const dir = this.paths.defaultWorkspaceDir;
    if (
      this.defaultRepoReady &&
      existsSync(join(dir, ".git")) &&
      (!format || format === this.defaultRepoFormat)
    )
      return Promise.resolve(dir);
    const creating = this.createDefaultRepo(dir, format)
      .then((made) => {
        this.defaultRepoReady = true;
        this.defaultRepoFormat = format;
        return made;
      })
      .finally(() => {
        if (this.creatingDefaultRepo === creating) this.creatingDefaultRepo = undefined;
      });
    this.creatingDefaultRepo = creating;
    return creating;
  }

  /**
   * Makes the default repository, or finishes one an earlier launch stopped
   * before its first commit (INF-3307): a `.git` with no commit has nothing a
   * task's branch can start from. Each step is safe to run again. With
   * `format`, one in the other format is made again while it holds only its
   * first commit and a commit a home sent before, as an earlier version left
   * a computer that runs work's, made in that computer's own format
   * (INF-15853); one holding a task's work is refused (`clearOtherFormat`).
   */
  private async createDefaultRepo(dir: string, format?: ObjectFormat): Promise<string> {
    if (format && existsSync(join(dir, ".git")))
      // i18n-exempt: an error's subject, which reaches Error in clearOtherFormat
      await clearOtherFormat(dir, format, "The default workspace here", async (ref, commit) =>
        ref === "refs/heads/main"
          ? (await git(dir, ["rev-list", "--count", commit])) === "1"
          : ref === SEEDED_REF || ref === OLDER_SEEDED_REF,
      );
    if (existsSync(join(dir, ".git"))) {
      try {
        await git(dir, ["rev-parse", "--verify", "HEAD^{commit}"]);
        return dir;
      } catch {
        // No first commit yet: finish making it below.
      }
    }
    await mkdir(dir, { recursive: true });
    await initRepository(dir, format, "workspace");
    await git(dir, ["config", "user.name", APP_GIT_NAME]);
    await git(dir, ["config", "user.email", APP_GIT_EMAIL]);
    await writeFile(
      join(dir, "README.md"),
      "# Infinitary workspace\n\nThe app-managed default workspace. Tasks not tied to a registered repo run here, one git worktree per task.\n",
    );
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "initialize default workspace"]);
    return dir;
  }
}
