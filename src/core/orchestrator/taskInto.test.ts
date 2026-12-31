import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ApiRoute } from "../forge/api";
import { guardApiWrite, MERGE_WRITE_REFUSAL } from "../forge/apiWriteGuard";
import { type FirstmateTaskToolsHost, firstmateTaskTools } from "./firstmateTaskTools";
import { routeWorkingBranches } from "./protectedBranches";
import { checkPlanBranches, checkTaskInto, INTO_PERSONAL_REFUSAL, intoChecker } from "./taskInto";

// Integration budget (docs/test-cohorts.md): real git, the slowest case under a second.
vi.setConfig({ testTimeout: 5_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" })
    .toString()
    .trim();

/** A project cloned from an origin holding main, staging and hotfix. */
function project(workingBranch?: string): RepoView {
  const root = scratchDir("infinitary-task-into-");
  const bare = join(root, "origin.git");
  const folder = join(root, "meter");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", bare], { stdio: "pipe" });
  execFileSync("git", ["clone", bare, folder], { stdio: "pipe" });
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@localhost");
  git(folder, "commit", "--allow-empty", "-m", "chore: start");
  for (const branch of ["main", "staging", "hotfix"])
    git(folder, "push", "origin", `HEAD:refs/heads/${branch}`);
  return {
    id: "repo-meter",
    name: "meter",
    path: folder,
    kind: "git",
    delivery: "direct-pr",
    ...(workingBranch ? { workingBranch } : {}),
  } as unknown as RepoView;
}

// Part 2 of the working-branch plan: the first mate's create_task,
// spawn_crewmate and update_task refuse a branch missing where the project
// lives, one under infinitary-batch/, the task's own branch, and any branch on
// the personal workspace.
describe("checkTaskInto", () => {
  it("keeps a branch that is where the project lives", async () => {
    await expect(checkTaskInto({ into: " hotfix ", repo: project("staging") })).resolves.toEqual({
      into: "hotfix",
    });
  });

  it("refuses a branch that is not where the project lives", async () => {
    const answer = await checkTaskInto({ into: "release", repo: project("staging") });
    expect(answer).toEqual({ refused: expect.stringContaining('into "release" is not a branch') });
  });

  // INF-23273: a batch's branch is known under the project's own batch branch name too, by the
  // record, so a teammate's branch that only starts the same way is taken.
  it("refuses a batch's branch, under either name, even where the project lives", async () => {
    const own = "acme/batch-3fa9c1d2";
    const repo: RepoView = {
      ...project(),
      batch: { line: [], ownBranches: [{ branch: own, origin: null, at: 1 }] } as never,
    };
    for (const into of ["infinitary-batch/x", own, "acme/batch-notes"])
      git(repo.path, "push", "origin", `HEAD:refs/heads/${into}`);
    for (const into of ["infinitary-batch/x", own])
      expect(await checkTaskInto({ into, repo })).toEqual({
        refused: expect.stringContaining("keeps for its batches"),
      });
    expect(await checkTaskInto({ into: "acme/batch-notes", repo })).toEqual({
      into: "acme/batch-notes",
    });
  });

  it("refuses the task's own branch, even where the project lives", async () => {
    const repo = project();
    git(repo.path, "push", "origin", "HEAD:refs/heads/fm/task-ab12");
    const answer = await checkTaskInto({
      into: "fm/task-ab12",
      repo,
      ownBranches: ["fm/task-ab12"],
    });
    expect(answer).toEqual({ refused: expect.stringContaining("this task's own branch") });
  });

  it("refuses any branch on the personal workspace", async () => {
    const repo = { ...project(), kind: "personal" } as RepoView;
    await expect(checkTaskInto({ into: "hotfix", repo })).resolves.toEqual({
      refused: INTO_PERSONAL_REFUSAL,
    });
  });

  it("keeps nothing for the project's own branch and says so", async () => {
    const answer = await checkTaskInto({ into: "staging", repo: project("staging") });
    expect(answer).toEqual({ note: expect.stringContaining("staging is already meter's branch") });
    const onDefault = await checkTaskInto({ into: "main", repo: project() });
    expect(onDefault).toEqual({ note: expect.stringContaining("main is already meter's branch") });
  });

  // Outside issue #2427, a branch lost: the clone keeps the default it was made
  // with, main, after the host's became staging.
  describe("in a project whose default branch changed on its host", () => {
    const changed = () => {
      const repo = { ...project(), delivery: "queue-pr" } as RepoView;
      git(repo.path, "commit", "--allow-empty", "-m", "fix: staging");
      git(repo.path, "push", "origin", "HEAD:refs/heads/staging");
      return repo;
    };
    const hostDefault = async () => "staging";

    it("keeps the old default as the task's own branch, and nothing for the new one", async () => {
      const repo = changed();
      await expect(checkTaskInto({ into: "main", repo, hostDefault })).resolves.toEqual({
        into: "main",
      });
      await expect(checkTaskInto({ into: "staging", repo, hostDefault })).resolves.toEqual({
        note: expect.stringContaining("staging is already meter's branch"),
      });
    });

    // Naming the old default was dropped as the project's own, so the work went into the new one.
    it("answers create_task and update_task by the host's default", async () => {
      const repo = changed();
      const { checkInto } = firstmateTaskTools({
        options: {
          supervisor: {},
          repos: { get: () => repo },
          tasks: { resolve: () => ({ repoId: repo.id, shape: null }) },
          hostDefaultBranch: hostDefault,
        },
      } as unknown as FirstmateTaskToolsHost);
      for (const call of [{ repoId: repo.id }, { task: "MTR-1" }]) {
        await expect(checkInto?.({ into: "main", ...call })).resolves.toEqual({ into: "main" });
        await expect(checkInto?.({ into: "staging", ...call })).resolves.toEqual({
          note: expect.stringContaining("staging is already meter's branch"),
        });
      }
    });

    // Kept as the task's own, the project's branch would take the work out of its batches.
    it("keeps no branch while the host cannot say which is the project's own", async () => {
      const repo = changed();
      const unread = async () => {
        throw new Error("the host did not answer");
      };
      await expect(checkTaskInto({ into: "staging", repo, hostDefault: unread })).resolves.toEqual({
        refused: expect.stringContaining("the host did not answer"),
      });
    });

    const PART = {
      id: "read",
      title: "Read the meter",
      goal: "Read it.",
      kind: "implement" as const,
      needs: [],
      into: "feature/x",
      into_new: true as const,
    };
    const start = (repo: RepoView, hostDefaultBranch: () => Promise<string>) =>
      checkPlanBranches(
        {
          tasks: { get: () => ({ repoId: repo.id }) },
          repos: { get: () => repo, list: () => [repo] },
          hostDefaultBranch,
        } as unknown as Parameters<typeof checkPlanBranches>[0],
        "plan",
        [PART],
        { declared: [PART] },
      );
    const tip = (repo: RepoView, branch: string) =>
      git(repo.path, "ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0];

    it("makes a plan's new branch from the new default", async () => {
      const repo = changed();
      await start(repo, hostDefault);
      expect(tip(repo, "feature/x")).toBe(tip(repo, "staging"));
      expect(tip(repo, "staging")).not.toBe(tip(repo, "main"));
    });

    it("makes no branch while the host cannot say", async () => {
      const repo = changed();
      const answer = await start(repo, async () => {
        throw new Error("the host did not answer");
      });
      expect(answer).toEqual({ refused: expect.stringContaining("the host did not answer") });
      expect(tip(repo, "feature/x")).toBe("");
    });
  });

  // A local merge moves only a branch the folder holds, and was refused at the
  // click for one that was only on origin.
  describe("for work that merges on this computer, in a project with an origin", () => {
    it("refuses a branch that is only on origin, and keeps one in the folder", async () => {
      const repo = { ...project(), delivery: "local-only" } as RepoView;
      await expect(checkTaskInto({ into: "hotfix", repo })).resolves.toEqual({
        refused: expect.stringContaining('"hotfix" is on origin and not in meter\'s folder'),
      });
      git(repo.path, "branch", "hotfix");
      await expect(checkTaskInto({ into: "hotfix", repo })).resolves.toEqual({ into: "hotfix" });
    });

    it("reads the task's own delivery over its project's", async () => {
      const repo = { ...project(), delivery: "local-only" } as RepoView;
      const checkInto = intoChecker({
        repos: { get: () => repo },
        tasks: {
          resolve: () => ({ repoId: repo.id, shape: { delivery_ask: "direct-pr" as const } }),
        },
        hostDefault: async () => "main",
      });
      await expect(checkInto({ into: "hotfix", task: "MTR-1" })).resolves.toEqual({
        into: "hotfix",
      });
      const refused = { refused: expect.stringContaining("is on origin and not in") };
      await expect(checkInto({ into: "hotfix", task: "MTR-1", delivery: null })).resolves.toEqual(
        refused,
      );
      await expect(checkInto({ into: "hotfix", repoId: repo.id })).resolves.toEqual(refused);
    });
  });
});

const route = (rest: string): ApiRoute => ({
  method: "DELETE",
  write: true,
  path: `/repos/examples/meter/${rest}`,
  rest,
  rerun: false,
  own: true,
});

// Part 2 of the working-branch plan: the write guard protects the branch an
// open task's work goes into.
describe("the write guard on a task's own branch", () => {
  it("refuses deleting the branch an open task of that project goes into", async () => {
    const protect = routeWorkingBranches(
      { list: () => [{ id: "repo-meter", origin: "https://github.com/examples/meter.git" }] },
      "/repos/examples/meter/git/refs/heads/hotfix",
      {
        listLive: () => [
          { repoId: "repo-meter", shape: { into: "hotfix" } },
          { repoId: "repo-other", shape: { into: "release" } },
        ],
      },
    );
    const write = (branch: string) =>
      guardApiWrite(
        "github",
        route(`git/refs/heads/${branch}`),
        undefined,
        () => Promise.resolve("main"),
        protect,
      );
    await expect(write("hotfix")).rejects.toMatchObject({
      failure: "refused",
      message: MERGE_WRITE_REFUSAL,
    });
    await expect(write("release")).resolves.toBeUndefined();
  });
});
