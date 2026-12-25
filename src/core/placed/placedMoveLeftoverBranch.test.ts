import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adoptHere,
  commit,
  computerAccount,
  gitProject,
  MODEL,
  model,
  PROVIDER,
  placedWorldHooks,
  world,
} from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { changesWithout } from "../connection/contractChanges";
import { git } from "../workspace/git";
import { taskOfBranch } from "../workspace/taskBranches";

// Intent: the move-in brief. On Dec 17, three started tasks did not move from the home to a
// computer that runs work: "The branch … is taken. Give this task another branch name." That
// computer's clone of the project held origin's copy of each task's pushed branch, fetched
// there by other work, and the move counted it as another's. A leftover copy of the task's
// own branch there must not stop the move, and a branch there holding commits the task does
// not have is never overwritten or deleted: the move refuses and says so. Both sides are
// real here: the home, the computer, and git on each.

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on both sides
// (Mac fastest of the slowest case 3.3 s).
vi.setConfig({ testTimeout: 20_000 });

// As placedWorkingCopies.test.ts: git here runs at this run's own priority, since this file
// is about a placed task's move, not the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });
afterEach(() => vi.unstubAllEnvs());

/**
 * A project that lives on a forge, so the computer keeps its own clone of it, as it keeps
 * Infinitary's: git on both sides reads its address as the bare repository on disk. A task
 * started here has committed and pushed its branch, and holds work left to commit.
 */
async function pushedTaskHere(options: { changes?: readonly string[] } = {}) {
  const project = await gitProject();
  const address = "https://github.com/examples/website.git";
  const config = join(scratchDir("moving-branch-config-"), "gitconfig");
  writeFileSync(config, `[url "${project.origin}"]\n\tinsteadOf = ${address}\n`);
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  await git(project.home, ["remote", "set-url", "origin", address]);
  const at = await world(() => project.forge(Buffer.alloc(0)), {
    runsHere: true,
    signedInTo: [computerAccount("acct_placed_there", PROVIDER)],
    served: [{ accountId: "acct_placed_there", models: [{ provider: PROVIDER, id: MODEL }] }],
    forges: () => ({
      hosts: [{ host: "github.com", name: "GitHub" }],
      signIns: [{ host: "github.com", name: "GitHub", login: "crew", state: "ok", since: 1 }],
    }),
    ...(options.changes ? { changes: options.changes } : {}),
  });
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([]);
  await at.start("t-moving", "Make the footer blue.", repo.id, "here");
  await expect.poll(() => home.tasks.get("t-moving")?.activity).toBe("idle");
  const here = home.tasks.get("t-moving")?.worktreeDir ?? "";
  const branch = home.tasks.get("t-moving")?.branch ?? "";
  writeFileSync(join(here, "footer.html"), "<footer>blue</footer>\n");
  const pushed = await commit(here, "feat: a blue footer");
  await git(here, ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);
  writeFileSync(join(here, "footer.html"), "<footer>navy</footer>\n");
  const tip = await commit(here, "fix: a darker footer");
  writeFileSync(join(here, "notes.txt"), "still thinking\n");

  // Another task there fetches the project, as a crewmate does before a rebase, so the
  // computer's clone holds origin's copy of the moving task's branch.
  await at.start("t-fetching", "Rebase on main.", repo.id);
  await expect.poll(() => home.tasks.get("t-fetching")?.activity).toBe("idle");
  const fetching = at.folders("t-fetching").work;
  await git(fetching, ["fetch", "--quiet", "origin"]);
  const clone = await git(fetching, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  expect(await git(clone, ["rev-parse", `refs/remotes/origin/${branch}`])).toBe(pushed);

  const move = async () => {
    expect(
      await home.supervisor.moves.requestComputerMove("t-moving", at.deviceId, "captain"),
    ).toMatchObject({ ok: true });
    await expect
      .poll(() => home.tasks.get("t-moving")?.shape?.computer_move, { timeout: 15_000 })
      .toBeUndefined();
  };
  const unfinished = () =>
    home.tasks
      .timeline("t-moving")
      .map((event) => event.text)
      .filter((text) => text.includes("did not finish"));
  // The task's own branch left there with no folder, as a removal cut short leaves one,
  // holding a commit made there that never reached this computer.
  const leaveTheirs = async () => {
    const own = await git(fetching, ["rev-parse", "--abbrev-ref", "HEAD"]);
    await git(fetching, ["switch", "--quiet", "-c", branch, `refs/remotes/origin/${branch}`]);
    writeFileSync(join(fetching, "footer.html"), "<footer>teal</footer>\n");
    const theirs = await commit(fetching, "feat: a teal footer");
    await git(fetching, ["switch", "--quiet", own]);
    await git(clone, ["config", `branch.${branch}.infinitaryTask`, "t-moving"]);
    return theirs;
  };
  return { at, home, here, branch, pushed, tip, clone, move, unfinished, leaveTheirs };
}

describe("a started task moving to a computer that holds a copy of its branch", () => {
  it("moves there with its work when that computer's clone already fetched the task's pushed branch", async () => {
    const { at, home, branch, pushed, tip, clone, move, unfinished } = await pushedTaskHere();

    await move();

    expect(unfinished()).toEqual([]);
    expect(home.tasks.get("t-moving")?.deviceId).toBe(at.deviceId);
    expect(home.tasks.get("t-moving")?.branch).toBe(branch);
    const there = at.folders("t-moving").work;
    expect(await git(there, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branch);
    expect(await git(there, ["rev-parse", "HEAD"])).toBe(tip);
    expect(readFileSync(join(there, "notes.txt"), "utf8")).toBe("still thinking\n");
    expect(await git(clone, ["rev-parse", `refs/remotes/origin/${branch}`])).toBe(pushed);
  });

  it("takes a branch of the task's name there that holds only commits the task has, at the moved commit", async () => {
    const { at, home, branch, tip, clone, move, unfinished } = await pushedTaskHere();
    // A crewmate there made a local branch from origin's copy to read it.
    await git(clone, ["branch", branch, `refs/remotes/origin/${branch}`]);

    await move();

    expect(unfinished()).toEqual([]);
    expect(home.tasks.get("t-moving")?.deviceId).toBe(at.deviceId);
    expect(await git(at.folders("t-moving").work, ["rev-parse", "HEAD"])).toBe(tip);
    expect(await git(clone, ["rev-parse", `refs/heads/${branch}`])).toBe(tip);
    expect(await taskOfBranch(clone, branch)).toBe("t-moving");
  });

  it("refuses a branch of the task's name there that holds a commit the task lacks before anything moves, and leaves it and the task as they were", async () => {
    const { at, home, here, branch, pushed, tip, clone, unfinished, leaveTheirs } =
      await pushedTaskHere();
    const theirs = await leaveTheirs();

    // The move's rehearsal there (docs/helper.md, "A move's rehearsal") refuses it when asked.
    const asked = await home.supervisor.moves.requestComputerMove(
      "t-moving",
      at.deviceId,
      "captain",
    );

    expect(asked).toMatchObject({ ok: false });
    expect(asked.text).toContain(
      `The branch ${branch} where this task moves holds commits this task does not have, so the move left it as it was.`,
    );
    expect(home.tasks.get("t-moving")?.shape?.computer_move).toBeUndefined();
    expect(unfinished()).toEqual([]);
    expect(home.tasks.get("t-moving")?.deviceId ?? null).toBeNull();
    expect(home.tasks.get("t-moving")?.worktreeDir).toBe(here);
    expect(await git(here, ["rev-parse", "HEAD"])).toBe(tip);
    expect(readFileSync(join(here, "notes.txt"), "utf8")).toBe("still thinking\n");
    expect(await git(clone, ["rev-parse", `refs/heads/${branch}`])).toBe(theirs);
    expect(await taskOfBranch(clone, branch)).toBe("t-moving");
    expect(await git(clone, ["rev-parse", `refs/remotes/origin/${branch}`])).toBe(pushed);
  });

  it("on a computer whose build has no rehearsal, the landing itself refuses that branch, and the move undoes with the task as it was", async () => {
    const { home, here, branch, pushed, tip, clone, move, unfinished, leaveTheirs } =
      await pushedTaskHere({ changes: changesWithout("landing-rehearsal") ?? [] });
    const theirs = await leaveTheirs();

    await move();

    expect(unfinished()).toEqual([
      expect.stringContaining(
        `The branch ${branch} where this task moves holds commits this task does not have, so the move left it as it was.`,
      ),
    ]);
    expect(home.tasks.get("t-moving")?.deviceId ?? null).toBeNull();
    expect(home.tasks.get("t-moving")?.worktreeDir).toBe(here);
    expect(await git(here, ["rev-parse", "HEAD"])).toBe(tip);
    expect(readFileSync(join(here, "notes.txt"), "utf8")).toBe("still thinking\n");
    expect(await git(clone, ["rev-parse", `refs/heads/${branch}`])).toBe(theirs);
    expect(await taskOfBranch(clone, branch)).toBe("t-moving");
    expect(await git(clone, ["rev-parse", `refs/remotes/origin/${branch}`])).toBe(pushed);
  });
});
