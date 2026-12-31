import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { mounts, nothingMounted } from "../../../tests/helpers/mounts";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopies } from "../helper/workingCopies";
import { homeProjectWorkspace } from "../homeProjectGit";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { APP_GIT_IDENTITY, git } from "./git";
import { RepoRegistry } from "./repoRegistry";

/**
 * A working copy whose folder is away while its project goes on (issue
 * #3590), over the wiring each computer keeps its copies with: another task
 * of the project starts, the folder is put back and its next commit goes to
 * the task's branch; and a close, a new copy and the pool work on a copy a
 * cut-short prune left locked, which git would neither move nor remove. A
 * removal a mounted disk refused leaves the copy kept as before.
 */

// Integration budget (docs/test-cohorts/away-copies.md): real git.
vi.setConfig({ testTimeout: 15_000 });

// The test setup loads some of these modules before the mocks below.
vi.hoisted(() => vi.resetModules());
vi.mock("../platform", async (load) =>
  (await import("../../../tests/helpers/mounts")).platformWithMounts(load),
);
vi.mock("../plainFs", async (load) =>
  (await import("../../../tests/helpers/mounts")).plainFsWithMounts(load),
);
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

beforeEach(() => nothingMounted());

async function projectAt(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "--quiet", "--initial-branch=main"]);
  await commit(dir, "README.md");
  return dir;
}

async function commit(dir: string, file: string): Promise<string> {
  writeFileSync(join(dir, file), "written by the task\n");
  await git(dir, ["add", "-A"]);
  await git(dir, [...APP_GIT_IDENTITY, "commit", "--quiet", "-m", `add ${file}`]);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** The first mate's computer: its task record and the copies it keeps, wired as the app wires them. */
async function home() {
  const paths = appPathsFor(scratchDir("infinitary-away-home-"));
  const db = openInMemoryDatabase();
  const repos = new RepoRegistry(db, paths.fleetDir);
  const tasks = new TaskService({ db, repos, strict: true });
  const workspace = homeProjectWorkspace(
    paths,
    () => [],
    () => tasks,
    () => repos,
  );
  const repo = await projectAt(join(scratchDir("infinitary-away-project-"), "project"));
  const start = async (id: string) => {
    const copy = await workspace.createTaskWorktree(id, repo);
    if (!tasks.get(id))
      seedTask(tasks, {
        id,
        title: "Add a file",
        status: "idle",
        repoDir: repo,
        worktreeDir: copy.cwd,
        branch: copy.branch,
      });
    return copy;
  };
  return { paths, tasks, workspace, repo, start };
}

/** What a prune of the app's leaves in the copy when the app is stopped inside it. */
async function cutShort(cwd: string): Promise<void> {
  writeFileSync(
    join(await git(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"]), "locked"),
    "Infinitary: this task's folder is away\n",
  );
}

const entries = (repo: string) => readdirSync(join(repo, ".git", "worktrees")).sort();

it("commits to the task's own branch once its folder is back, though another task started meanwhile", async () => {
  const { repo, start } = await home();
  const task = await start("aaaa1111");
  await commit(task.cwd, "first.txt");
  renameSync(task.cwd, `${task.cwd}-aside`);
  await start("bbbb2222");
  renameSync(`${task.cwd}-aside`, task.cwd);
  const next = await commit(task.cwd, "second.txt");
  expect(await git(repo, ["rev-parse", task.branch])).toBe(next);
});

it("keeps the same on a computer that runs work for its home", async () => {
  const dataDir = scratchDir("infinitary-away-computer-");
  const copies = new WorkingCopies(dataDir, { pool: false });
  const origin = await projectAt(join(scratchDir("infinitary-away-origin-"), "project"));
  await copies.prepare("t-away", { origin });
  const cwd = join(copies.worktreesDir, "t-away");
  const branch = await git(cwd, ["branch", "--show-current"]);
  renameSync(cwd, `${dataDir}/aside`);
  await copies.prepare("t-other", { origin });
  renameSync(`${dataDir}/aside`, cwd);
  await commit(cwd, "second.txt");
  expect(await git(cwd, ["log", "--format=%s", "-1", branch])).toBe("add second.txt");
});

it.each(["here", "on a computer that runs work"])(
  "keeps a copy whose removal a mounted disk refused, its folder away after it, %s",
  async (where) => {
    let cwd: string;
    let other: () => Promise<unknown>;
    let remove: () => Promise<unknown>;
    if (where === "here") {
      const { start, workspace } = await home();
      const task = await start("aaaa1111");
      cwd = task.cwd;
      other = () => start("bbbb2222");
      remove = async () => {
        const retired = await workspace.retireTaskWorktree(task);
        if (retired.outcome === "kept") throw new Error(retired.reason);
      };
    } else {
      const copies = new WorkingCopies(scratchDir("infinitary-away-computer-"), { pool: false });
      const origin = await projectAt(join(scratchDir("infinitary-away-origin-"), "project"));
      await copies.prepare("t-away", { origin });
      cwd = join(copies.worktreesDir, "t-away");
      other = () => copies.prepare("t-other", { origin });
      remove = () => copies.discard("t-away");
    }
    const branch = await git(cwd, ["branch", "--show-current"]);
    mkdirSync(join(cwd, "disk"));
    mounts.at = [join(realpathSync(cwd), "disk")];
    await expect(remove()).rejects.toThrow();
    expect(existsSync(cwd)).toBe(true);
    nothingMounted();
    renameSync(cwd, `${cwd}-aside`);
    await other();
    renameSync(`${cwd}-aside`, cwd);
    await commit(cwd, "second.txt");
    expect(await git(cwd, ["log", "--format=%s", "-1", branch])).toBe("add second.txt");
  },
);

it("forgets a copy whose folder is away once its task closes, its branch included", async () => {
  const { repo, start, workspace } = await home();
  const task = await start("aaaa1111");
  const head = await commit(task.cwd, "first.txt");
  // Git removes no locked copy, and its branch stays with it.
  await cutShort(task.cwd);
  renameSync(task.cwd, `${task.cwd}-aside`);
  // The task's row still reads open here, as while its close runs.
  const retired = await workspace.retireTaskWorktree(task);
  if (retired.outcome !== "removed" || !retired.kept) throw new Error("its work was not saved");
  expect(await git(repo, ["rev-list", retired.kept.sha])).toContain(head);
  expect(await git(repo, ["branch", "--list", task.branch])).toBe("");
  await start("bbbb2222");
  expect(entries(repo)).not.toContain(basename(task.cwd));
});

it("makes the task's copy anew where a start is asked to, its folder still away", async () => {
  const { repo, start } = await home();
  const task = await start("aaaa1111");
  renameSync(task.cwd, `${task.cwd}-aside`);
  const again = await start("aaaa1111");
  expect(existsSync(join(again.cwd, "README.md"))).toBe(true);
  const next = await commit(again.cwd, "second.txt");
  expect(await git(repo, ["rev-parse", again.branch])).toBe(next);
  // The new copy is held in its turn.
  renameSync(again.cwd, `${again.cwd}-aside-too`);
  await start("bbbb2222");
  expect(entries(repo)).toContain(basename(again.cwd));
});

// The pool deletes a locked copy, since git will not move it.
it("hands a closed task's copy on through the pool, though a cut-short prune left it locked", async () => {
  const { start, workspace } = await home();
  const task = await start("aaaa1111");
  await cutShort(task.cwd);
  await workspace.retireTaskWorktree(task);
  await workspace.poolSettled();
  expect(workspace.pooledTrees()).toHaveLength(1);
  const [slot] = workspace.pooledTrees();
  await cutShort(slot ?? "");
  expect((await start("bbbb2222")).acquired?.source).toBe("pool");
});
