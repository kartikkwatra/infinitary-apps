import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

/**
 * The rule (outside issue #3589, part 1): a start never works in another
 * repository's copy because the task was there before it moved. A copy at the
 * task's own path in another repository is saved and removed, and a new one
 * made in the right repository, only when that repository marks the copy's
 * branch as this task's. Every other folder there stays exactly as it was.
 * A bounded check: every case below, each copy made by git at the task's path
 * and then started through `WorkspaceService.createTaskWorktree`. What must
 * happen is worked out from what the case made.
 */

// Integration budget (docs/test-cohorts.md): the bounded check took 12.2 s on
// a loaded Mac, five times which rounds up to this.
vi.setConfig({ testTimeout: 65_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** Whose the copy's branch is, as its own repository says. */
const OWNERS = ["this task", "another task", "nobody", "nobody, by name", "detached"] as const;

type Case = {
  repository: "first" | "right";
  owner: (typeof OWNERS)[number];
  committed: boolean;
  edited: boolean;
  untracked: boolean;
};

function cases(): Case[] {
  const all: Case[] = [];
  for (const [repository, owner] of [
    ...OWNERS.map((owner) => ["first", owner] as const),
    ["right", "this task"] as const,
  ])
    for (const committed of [false, true])
      for (const edited of [false, true])
        for (const untracked of [false, true])
          all.push({ repository, owner, committed, edited, untracked });
  return all;
}

async function project(name: string): Promise<string> {
  const dir = scratchDir(`infinitary-moved-${name}-`);
  await git(dir, ["init", "--quiet", "--initial-branch=main"]);
  await git(dir, ["config", "user.name", "Someone"]);
  await git(dir, ["config", "user.email", "someone@localhost"]);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "--quiet", "-m", `docs: start ${name}`]);
  return dir;
}

/** Makes the case's copy at `cwd` and answers the branch it is on, null when detached. */
async function copyFor(repo: string, cwd: string, taskId: string, c: Case): Promise<string | null> {
  const branch =
    c.owner === "detached"
      ? null
      : c.owner === "nobody, by name"
        ? `fm/task-${taskId}`
        : `feat/work-${taskId}`;
  await git(repo, [
    "worktree",
    "add",
    "--quiet",
    ...(branch ? ["-b", branch] : ["--detach"]),
    cwd,
    "main",
  ]);
  if (c.owner === "this task")
    await git(repo, ["config", `branch.${branch}.infinitaryTask`, taskId]);
  if (c.owner === "another task")
    await git(repo, ["config", `branch.${branch}.infinitaryTask`, `other-${taskId}`]);
  if (c.committed) {
    writeFileSync(join(cwd, "work.txt"), `${taskId}\n`);
    await git(cwd, ["add", "work.txt"]);
    await git(cwd, ["commit", "--quiet", "-m", `feat: work of ${taskId}`]);
  }
  if (c.edited) writeFileSync(join(cwd, "README.md"), "# edited\n");
  if (c.untracked) writeFileSync(join(cwd, "notes.txt"), "untracked\n");
  return branch;
}

/** Where the copy belongs, its commit and branch, and every file git sees changed in it. */
async function stateOf(cwd: string): Promise<string> {
  return [
    await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    await git(cwd, ["status", "--porcelain=v2", "--branch", "--untracked-files=all"]),
  ].join("\n");
}

const LANES = 4;

const gitDirOf = (repo: string) => join(realpathSync(repo), ".git");

describe("a start of a task that moved here from another repository", () => {
  it("replaces only a copy its first repository marks as this task's, and saves what it held", async () => {
    const all = cases();
    expect(all).toHaveLength(48);
    await Promise.all(
      Array.from({ length: LANES }, async (_, lane) => {
        const first = await project("first");
        const right = await project("right");
        const rightMain = await git(right, ["rev-parse", "main"]);
        const paths = appPathsFor(scratchDir("infinitary-moved-home-"));
        const workspace = new WorkspaceService(paths, { pool: false });
        for (const [at, c] of all.entries()) {
          if (at % LANES !== lane) continue;
          const taskId = `mv${String(at).padStart(3, "0")}`;
          const name = JSON.stringify(c);
          const cwd = join(paths.worktreesDir, taskId);
          const from = c.repository === "first" ? first : right;
          const branch = await copyFor(from, cwd, taskId, c);
          const kept = `refs/infinitary/kept/${taskId}`;
          const before = await stateOf(cwd);

          const start = workspace.createTaskWorktree(
            taskId,
            right,
            undefined,
            undefined,
            branch ?? "",
          );

          if (c.repository === "right" || c.owner !== "this task") {
            // A folder of somebody else's may be refused; either way nothing in it changes.
            if (c.repository === "right") expect((await start).cwd, name).toBe(cwd);
            else await start.catch(() => {});
            expect(await stateOf(cwd), name).toBe(before);
            expect(await git(from, ["for-each-ref", kept]), name).toBe("");
            continue;
          }
          expect(await start, name).toMatchObject({ cwd, branch, repoDir: right });
          expect(await stateOf(cwd), name).toContain(gitDirOf(right));
          expect(await git(cwd, ["rev-parse", "HEAD"]), name).toBe(rightMain);
          expect(await git(cwd, ["status", "--porcelain"]), name).toBe("");
          expect(await git(first, ["for-each-ref", `refs/heads/${branch}`]), name).toBe("");
          expect(await git(first, ["worktree", "list"]), name).not.toContain(taskId);
          if (!c.committed && !c.edited && !c.untracked) {
            expect(await git(first, ["for-each-ref", kept]), name).toBe("");
            continue;
          }
          const files = (await git(first, ["ls-tree", "--name-only", kept])).split("\n");
          expect(files, name).toEqual([
            "README.md",
            ...(c.untracked ? ["notes.txt"] : []),
            ...(c.committed ? ["work.txt"] : []),
          ]);
          expect(await git(first, ["show", `${kept}:README.md`]), name).toBe(
            c.edited ? "# edited" : "# first",
          );
        }
        await workspace.deletionsSettled();
      }),
    );
  });

  it("does not start, and leaves the copy whole, when its work cannot be saved", async () => {
    const first = await project("first");
    const right = await project("right");
    const paths = appPathsFor(scratchDir("infinitary-moved-home-"));
    const workspace = new WorkspaceService(paths, { pool: false });
    const cwd = join(paths.worktreesDir, "mvkept");
    const branch = await copyFor(first, cwd, "mvkept", {
      repository: "first",
      owner: "this task",
      committed: true,
      edited: false,
      untracked: true,
    });
    const index = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    writeFileSync(index, "not an index");

    await expect(
      workspace.createTaskWorktree("mvkept", right, undefined, undefined, branch ?? ""),
    ).rejects.toThrow(
      `The working copy this task left at ${cwd} belongs to another repository and could not be saved and removed first`,
    );

    expect(existsSync(join(cwd, "work.txt"))).toBe(true);
    expect(existsSync(join(cwd, "notes.txt"))).toBe(true);
    expect(await git(right, ["for-each-ref", "--format=%(refname)"])).toBe("refs/heads/main");
  });
});
