import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "@shared/deviceNames";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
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

// Intent: INF-15289's approved plan, part 2 (landing rehearsal): before the computer a task
// leaves lets anything go, the computer it moves to answers whether it can take it, and a
// refusal says why and what lets the move pass, while the conversation, the line place and
// the working copy stay as they were. A computer on a build without the rehearsal moves as
// before. Both sides are real here: the home, the computer, and git on each.

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on both sides, as
// placedMoveLeftoverBranch.test.ts, whose budget this takes.
vi.setConfig({ testTimeout: 20_000 });

// As placedWorkingCopies.test.ts: git here runs at this run's own priority, since this file
// is about a placed task's move, not the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });
afterEach(() => vi.unstubAllEnvs());

/**
 * A task started on this Mac with a commit and work left to commit, and the
 * computer that runs work, which keeps its own clone of the project from
 * another task started there. The project lives on a forge, as in
 * placedMoveLeftoverBranch.test.ts, so a move lands in that same clone: git
 * on both sides reads its address as the bare repository on disk.
 */
async function startedHere(
  options: Parameters<typeof world>[1] = {},
  { other = true }: { other?: boolean } = {},
) {
  const project = await gitProject();
  const address = "https://github.com/examples/website.git";
  const config = join(scratchDir("moving-rehearsal-config-"), "gitconfig");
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
    ...options,
  });
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([]);
  await at.start("t-moving", "Make the footer blue.", repo.id, "here");
  await expect.poll(() => home.tasks.get("t-moving")?.activity).toBe("idle");
  const here = home.tasks.get("t-moving")?.worktreeDir ?? "";
  const branch = home.tasks.get("t-moving")?.branch ?? "";
  writeFileSync(join(here, "footer.html"), "<footer>blue</footer>\n");
  const tip = await commit(here, "feat: a blue footer");
  writeFileSync(join(here, "notes.txt"), "still thinking\n");
  let clone = "";
  if (other) {
    await at.start("t-other", "Fix the header.", repo.id);
    await expect.poll(() => home.tasks.get("t-other")?.activity).toBe("idle");
    clone = await git(at.folders("t-other").work, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
  }
  const ask = () => home.supervisor.moves.requestComputerMove("t-moving", at.deviceId, "captain");
  /** The task, its working copy here and its conversation, as they were before the ask. */
  const untouched = async () => {
    expect(home.tasks.get("t-moving")?.shape?.computer_move).toBeUndefined();
    expect(home.tasks.get("t-moving")?.deviceId ?? null).toBeNull();
    expect(home.tasks.get("t-moving")?.worktreeDir).toBe(here);
    expect(await git(here, ["rev-parse", "HEAD"])).toBe(tip);
    expect(readFileSync(join(here, "notes.txt"), "utf8")).toBe("still thinking\n");
    expect(home.supervisor.sessions.conversationHeld("t-moving")).toBe(true);
  };
  return { at, home, here, branch, tip, clone, ask, untouched, config, address };
}

describe("a move's rehearsal on the computer a task moves to", () => {
  it("refuses a branch of the task's name there that belongs to another task, and moves nothing", async () => {
    const { branch, clone, ask, untouched } = await startedHere();
    await git(clone, ["branch", branch, "main"]);
    await git(clone, ["config", `branch.${branch}.infinitaryTask`, "t-another"]);
    const theirs = await git(clone, ["rev-parse", `refs/heads/${branch}`]);

    const asked = await ask();

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      `The branch ${branch} where this task moves belongs to another task, so the move left it as it was. The task moves there once that branch is gone.`,
    );
    await untouched();
    expect(await git(clone, ["rev-parse", `refs/heads/${branch}`])).toBe(theirs);
    expect(await taskOfBranch(clone, branch)).toBe("t-another");
  });

  it("refuses when that computer has too little disk space for the work, and moves nothing", async () => {
    // No disk room left there: the project's commits alone do not fit.
    const { ask, untouched } = await startedHere({ freeBytes: () => 0 });

    const asked = await ask();

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      "The computer it moves to has 0 KB free where the task's working copy goes",
    );
    expect(asked.text).toContain("The task moves there once that much is free.");
    await untouched();
  });

  it("refuses when that computer has no clone of the project and cannot reach where it lives, and moves nothing", async () => {
    const { clone, ask, untouched, config, address } = await startedHere();
    // That computer's clone is gone, and where the project lives no longer answers it.
    rmSync(clone, { recursive: true, force: true });
    writeFileSync(
      config,
      `[url "${join(scratchDir("moving-rehearsal-gone-"), "gone.git")}"]\n\tinsteadOf = ${address}\n`,
    );

    const asked = await ask();

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      "The computer it moves to could not reach the project where it lives, so it could not make the task's working copy.",
    );
    await untouched();
    expect(existsSync(clone)).toBe(false);
  });

  it("moves once that computer is back when its pause held the move while it was out of reach", async () => {
    // A computer that drops, or is still reconnecting, at the safe pause holds the move;
    // once it is back and caught up the move goes on, not at the shared tick a minute later.
    // No task of its own runs there, so nothing of its own is released when it is back.
    const { at, home, tip } = await startedHere({}, { other: false });
    await home.drop();
    await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);
    // As the ask leaves it, once its rehearsal passed.
    home.tasks.placement.setComputerMove("t-moving", {
      from: RUNS_ON_THIS_MAC,
      to: at.deviceId,
      by: "captain",
      at: Date.now(),
      phase: "waiting",
    });
    await home.supervisor.moves.driveComputerMoves();
    expect(home.tasks.get("t-moving")?.shape?.computer_move?.phase).toBe("waiting");
    expect(home.supervisor.sessions.conversationHeld("t-moving")).toBe(true);

    await home.listen();
    await expect
      .poll(() => home.tasks.get("t-moving")?.shape?.computer_move, { timeout: 15_000 })
      .toBeUndefined();
    expect(home.tasks.get("t-moving")?.deviceId).toBe(at.deviceId);
    expect(await git(at.folders("t-moving").work, ["rev-parse", "HEAD"])).toBe(tip);
  });

  it("moves to a computer on a build without the rehearsal as before, which checks at the landing", async () => {
    const { at, home, tip, ask } = await startedHere({
      freeBytes: () => 0,
      changes: changesWithout("landing-rehearsal") ?? [],
    });

    expect(await ask()).toMatchObject({ ok: true });
    await expect
      .poll(() => home.tasks.get("t-moving")?.shape?.computer_move, { timeout: 15_000 })
      .toBeUndefined();

    expect(home.tasks.get("t-moving")?.deviceId).toBe(at.deviceId);
    const there = at.folders("t-moving").work;
    expect(await git(there, ["rev-parse", "HEAD"])).toBe(tip);
    expect(readFileSync(join(there, "notes.txt"), "utf8")).toBe("still thinking\n");
  });

  it("refuses a move home through the same rehearsal when the branch of the task's name here belongs to another task", async () => {
    const { at, home, clone } = await startedHere();
    const branch = home.tasks.get("t-other")?.branch ?? "";
    const there = at.folders("t-other").work;
    writeFileSync(join(there, "header.html"), "<header>fixed</header>\n");
    const theirTip = await commit(there, "fix: the header");
    const repoDir = home.tasks.get("t-other")?.repoDir ?? "";
    await git(repoDir, ["branch", branch, "main"]);
    await git(repoDir, ["config", `branch.${branch}.infinitaryTask`, "t-another"]);
    const ours = await git(repoDir, ["rev-parse", `refs/heads/${branch}`]);

    const asked = await home.supervisor.moves.requestComputerMove(
      "t-other",
      RUNS_ON_THIS_MAC,
      "captain",
    );

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      `The branch ${branch} is taken in this project on ${HERE.this}, so the move left it as it was. The task moves there once that branch is gone or is this task's.`,
    );
    expect(home.tasks.get("t-other")?.shape?.computer_move).toBeUndefined();
    expect(home.tasks.get("t-other")?.deviceId).toBe(at.deviceId);
    expect(await git(there, ["rev-parse", "HEAD"])).toBe(theirTip);
    expect(await git(repoDir, ["rev-parse", `refs/heads/${branch}`])).toBe(ours);
    expect(await taskOfBranch(repoDir, branch)).toBe("t-another");
    expect(await git(clone, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).toBe(
      theirTip,
    );
  });

  it("refuses when that computer's clone of the project came from another address, and moves nothing", async () => {
    const { clone, ask, untouched } = await startedHere();
    const elsewhere = "https://github.com/someone-else/website.git";
    await git(clone, ["remote", "set-url", "origin", elsewhere]);

    const asked = await ask();

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      "The computer it moves to keeps a clone of the project from another address. The task moves there once that clone is removed.",
    );
    await untouched();
    expect(await git(clone, ["config", "--get", "remote.origin.url"])).toBe(elsewhere);
  });

  /** A task started on that computer, asked to move to this Mac, as it was before the ask. */
  const movingHome = async (options: Parameters<typeof world>[1] = {}) => {
    const { at, home } = await startedHere(options);
    const there = at.folders("t-other").work;
    const tip = await git(there, ["rev-parse", "HEAD"]);
    const ask = () =>
      home.supervisor.moves.requestComputerMove("t-other", RUNS_ON_THIS_MAC, "captain");
    const untouched = async () => {
      expect(home.tasks.get("t-other")?.shape?.computer_move).toBeUndefined();
      expect(home.tasks.get("t-other")?.deviceId).toBe(at.deviceId);
      expect(await git(there, ["rev-parse", "HEAD"])).toBe(tip);
    };
    return { home, ask, untouched };
  };

  it("refuses a move home when this Mac has too little disk space for the work, and moves nothing", async () => {
    let free = Number.MAX_SAFE_INTEGER;
    const { ask, untouched } = await movingHome({ homeCrew: { freeBytes: () => free } });
    free = 0;

    const asked = await ask();

    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      "The computer it moves to has 0 KB free where the task's working copy goes",
    );
    await untouched();
  });

  it("refuses a move home when this Mac no longer has the project's repository, and moves nothing", async () => {
    const { home, ask, untouched } = await movingHome();
    const repoDir = home.tasks.get("t-other")?.repoDir ?? "";
    const aside = `${repoDir}-aside`;
    renameSync(repoDir, aside);

    const asked = await ask();

    renameSync(aside, repoDir);
    expect(asked.ok).toBe(false);
    expect(asked.text).toContain(
      `${HERE.This} has no repository for this task's work, so it could not move.`,
    );
    await untouched();
  });

  // Intent: the review of this rehearsal (F15): a move home reads only what its landing
  // reads, and the landing replaces this Mac's own branch of the task with the arriving one.
  it("moves home when this Mac's branch of the task is at a commit its crewmate reset past there", async () => {
    const { at, home } = await startedHere();
    const branch = home.tasks.get("t-other")?.branch ?? "";
    const there = at.folders("t-other").work;
    const repoDir = home.tasks.get("t-other")?.repoDir ?? "";
    writeFileSync(join(there, "header.html"), "<header>draft</header>\n");
    const brought = await commit(there, "wip: a header draft");
    // That commit came home on the task's branch here; then the crewmate reset past it there.
    await git(repoDir, ["fetch", "--quiet", there, `${brought}:refs/heads/${branch}`]);
    await git(repoDir, ["config", `branch.${branch}.infinitaryTask`, "t-other"]);
    await git(there, ["reset", "--quiet", "--hard", "HEAD~1"]);
    writeFileSync(join(there, "header.html"), "<header>fixed</header>\n");
    const head = await commit(there, "fix: the header");
    await git(repoDir, ["fetch", "--quiet", there, `${head}:refs/infinitary/seen-head`]);

    const asked = await home.supervisor.moves.requestComputerMove(
      "t-other",
      RUNS_ON_THIS_MAC,
      "captain",
    );

    expect(asked).toMatchObject({ ok: true });
    await expect
      .poll(() => home.tasks.get("t-other")?.shape?.computer_move, { timeout: 15_000 })
      .toBeUndefined();
    expect(home.tasks.get("t-other")?.deviceId ?? null).toBeNull();
    const cwd = home.tasks.get("t-other")?.worktreeDir ?? "";
    expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(head);
  });
});
