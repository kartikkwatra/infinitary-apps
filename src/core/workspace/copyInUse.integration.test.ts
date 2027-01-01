import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { copyWhole, holdCopy } from "../../../tests/helpers/copyInUse";
import { service } from "../../../tests/helpers/workspaceServices";
import { CopyInUse } from "./copyInUse";
import { git } from "./git";
import { keptRefFor } from "./workspaceRefs";

/**
 * Intent (#3565, "App change"): when the app's own rename of a working copy
 * is refused and the folder is still there, nothing in it is deleted, its
 * branch stays checked out, and a later try removes it. One rule for every
 * copy: it is deleted only once a rename took it from its path.
 *
 * A bounded check: every way a copy leaves its path, each asked to retire
 * (its work saved first) and to be removed outright. On Windows a real
 * program works in the copy (`tests/helpers/copyInUse.ts`).
 */

// Integration budget (docs/test-cohorts/copy-in-use.md): real git, and on Windows a program's start.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TASK = "a1b2c3d4";

const LEAVES = {
  "goes to the pool": () => service(),
  "goes to the trash": () => service({ pool: false }),
  "has no trash to go to": async () => {
    const made = await service({ pool: false });
    writeFileSync(made.paths.worktreeTrashDir, "not a directory");
    return made;
  },
  "is a clone of its own": () => service({ ownClone: () => true }),
} satisfies Record<string, () => ReturnType<typeof service>>;

/** A copy as a task leaves one: a commit, an edit, a new file and files git ignores. */
async function worked(leaves: keyof typeof LEAVES) {
  const { workspace, paths } = await LEAVES[leaves]();
  const repo = paths.defaultWorkspaceDir;
  const copy = await workspace.createTaskWorktree(TASK, repo);
  writeFileSync(join(copy.cwd, ".gitignore"), "node_modules/\n.env\n");
  writeFileSync(join(copy.cwd, "meter.txt"), "counts every press\n");
  await git(copy.cwd, ["add", "-A"], { cloneOwnSettings: true });
  const as = ["-c", "user.name=Crew", "-c", "user.email=crew@localhost"];
  await git(copy.cwd, [...as, "commit", "--quiet", "-m", "feat: a meter"], {
    cloneOwnSettings: true,
  });
  writeFileSync(join(copy.cwd, "meter.txt"), "counts every press twice\n");
  writeFileSync(join(copy.cwd, "notes.txt"), "still thinking\n");
  writeFileSync(join(copy.cwd, ".env"), "PORT=4000\n");
  mkdirSync(join(copy.cwd, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(copy.cwd, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  return { workspace, repo, copy };
}

describe("a working copy a program is using", () => {
  for (const leaves of Object.keys(LEAVES) as (keyof typeof LEAVES)[]) {
    it(`stays whole on its branch while it is in use and goes once it is free, when it ${leaves}`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { workspace, repo, copy } = await worked(leaves);
      const before = await copyWhole(copy.cwd);
      expect(Object.keys(before.files)).toEqual(
        expect.arrayContaining([
          ".env",
          "meter.txt",
          "node_modules/left-pad/index.js",
          "notes.txt",
        ]),
      );
      const free = await holdCopy(copy.cwd);

      // Twice, since a start and a returning link ask again while it is still in use.
      for (const _try of [1, 2]) {
        expect(await workspace.retireTaskWorktree(copy)).toEqual({
          outcome: "kept",
          reason: expect.stringMatching(/EPERM|EACCES|EBUSY/),
          inUse: true,
        });
        await expect(workspace.removeTaskWorktree(copy)).rejects.toBeInstanceOf(CopyInUse);
        expect(await copyWhole(copy.cwd)).toEqual(before);
        expect(
          await git(repo, ["branch", "--list", "--format=%(refname:short)", copy.branch]),
        ).toBe(copy.branch);
        expect(await workspace.workspaceAt(TASK)).toMatchObject({ branch: copy.branch });
      }

      await free();
      expect(await workspace.retireTaskWorktree(copy)).toMatchObject({ outcome: "removed" });
      await workspace.poolSettled();
      await workspace.deletionsSettled();
      expect(existsSync(copy.cwd)).toBe(false);
      expect(await git(repo, ["branch", "--list", copy.branch])).toBe("");
      expect(await git(repo, ["show", `${keptRefFor(TASK)}:notes.txt`])).toBe("still thinking");
    });
  }

  // A lock refuses git's own move and not the app's rename, so it holds no copy in use.
  it("goes with its branch when it is only locked with git worktree lock", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { workspace, repo, copy } = await worked("goes to the pool");
    await git(repo, ["worktree", "lock", copy.cwd]);

    expect(await workspace.retireTaskWorktree(copy)).toMatchObject({ outcome: "removed" });
    await workspace.deletionsSettled();

    expect(existsSync(copy.cwd)).toBe(false);
    expect(await git(repo, ["branch", "--list", copy.branch])).toBe("");
    expect(await git(repo, ["worktree", "list", "--porcelain"])).not.toContain(TASK);
  });
});
