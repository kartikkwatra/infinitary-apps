/**
 * The host's own work in a project's folder as `InPlaceWork` files it
 * (docs/task-record.md): a merge that leaves the folder behind, a project
 * kept only on this computer, a folder that is missing or behind, a discard
 * that leaves its pull request open, and work the first mate declares in the
 * folder.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads what it answers, the cards and the record.
 * The cases drive real git.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { plainProblem } from "@shared/plainProblem";
import { isFolderRepair } from "@shared/routingPolicy";
import { signInPlace } from "@shared/signIns";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  SETTLE_MERGE,
  settleLines,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { closedCopiesParked, gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type Forge, ForgeError, type ForgePull } from "../forge";
import { crewmateComputersNote } from "../pi/piResources";
import type { CrewMachines } from "../placed/crewMachines";
import { couldNotStartOf, seedTask } from "../tasks/seedTask";
import type { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { type ChangeDelivery, createChangeDelivery } from "./changeDelivery";
import { folderUpToDateLine } from "./inPlaceWork";
import { FOLDER_REPAIR_TITLE, IN_PLACE_OPENING, PULL_REPAIR_TITLE } from "./intentBrief";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

/**
 * INF-549, the captain's words: "when a project folder couldn't be brought up
 * to date, were you informed? if so, why didn't you either resolve it, or ask
 * me? this needs to be corrected durably in infinitary." His approved plan: a
 * refused refresh leaves a note and a line on the merged task, and the host
 * files and starts one regular task under the project that works in the
 * folder itself, with no delivery line, and closes it once the folder is
 * clean, on the default branch and at or past the merged version.
 */
describe("a merge that leaves the project's folder behind (INF-549, real git)", {
  timeout: 60_000,
}, () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  const REAL_GIT_WAIT = { timeout: 20_000, interval: 25 };
  const run = (dir: string, ...args: string[]) =>
    git(dir, ["-c", "user.name=T", "-c", "user.email=t@l", ...args]);

  /** A project whose folder holds the captain's draft while origin moved on by one merge. */
  async function behindAfterMerge() {
    const crewmate = fakeCrewmate();
    let merged = "";
    const mergePullRequest = vi.fn(async (_taskId: string) => ({
      ok: true,
      text: "Change #2 is in on GitHub.",
      receipt: { head: merged, sha: merged },
    }));
    const harness = setup(crewmate, { realWorkspace: true, mergePullRequest });
    const { repo } = await harness.repos.setup({ kind: "init", name: "shop" });
    const folder = repo.path;
    await run(folder, "commit", "--allow-empty", "-m", "chore: start");
    const origins = scratchDir("infinitary-folder-origin-");
    const remote = join(origins, "origin.git");
    await git(origins, ["init", "--bare", "--initial-branch=main", remote]);
    await run(folder, "remote", "add", "origin", remote);
    await run(folder, "push", "-u", "origin", "main");
    await run(folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    // Merging is automatic in this project, as it was for the folder INB-9 repaired.
    harness.repos.configure(repo.id, { origin: remote, delivery: "direct-pr", autonomy: true });
    // The pull request merged where the project lives, not in the folder.
    const clones = scratchDir("infinitary-folder-clone-");
    const other = join(clones, "clone");
    await git(clones, ["clone", remote, other]);
    await run(other, "commit", "--allow-empty", "-m", "feat: the merged change (#2)");
    await run(other, "push", "origin", "main");
    merged = await git(other, ["rev-parse", "HEAD"]);
    writeFileSync(join(folder, "draft.txt"), "the captain's draft\n");
    const ship = (id: string, title: string) =>
      seedTask(harness.tasks, {
        id,
        title,
        status: "idle",
        repoId: repo.id,
        repoDir: folder,
      });
    return { ...harness, crewmate, mergePullRequest, repo, folder, remote, merged, ship };
  }

  function repairOf(tasks: TaskService, repoId: string) {
    return tasks.list().filter((row) => row.repoId === repoId && row.shape?.in_place);
  }

  it("the first mate's own merge files and starts the repair in the folder, with no delivery line, and the repair closes once the folder is current", async () => {
    const h = await behindAfterMerge();
    h.ship("shipped1", "Ship the shop");

    const reply = await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr");

    const [repair] = repairOf(h.tasks, h.repo.id);
    if (!repair) throw new Error("no repair task was filed");
    const sentence = `Merged, but your project's folder was not brought up to date: it has edits that are not committed. Infinitary started ${repair.key} "${FOLDER_REPAIR_TITLE}" to do it.`;
    expect(reply).toContain(sentence);
    expect(h.tasks.get("shipped1")).toMatchObject({ status: "done", closedReason: "merged" });
    // The fact is kept on the merged task's record, and it is the Activity
    // line, since the first mate's own settle writes none of its own.
    const note = h.tasks.timeline("shipped1").find((event) => event.data?.folderRefresh);
    expect(note).toMatchObject({ text: sentence, feed: true });
    expect(note?.data?.folderRefresh).toMatchObject({
      cause: "dirty",
      branch: "main",
      reach: h.merged,
    });
    expect(repair).toMatchObject({
      title: FOLDER_REPAIR_TITLE,
      startPolicy: "when-ready",
    });

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const session = h.sessionSpecs.at(-1);
    expect(session?.cwd).toBe(h.folder);
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "active", worktreeDir: "", branch: "" });
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(`Folder: ${h.folder}`);
    expect(brief).toContain(`Merged version: ${h.merged}`);
    expect(brief).toContain(
      "Why it was not brought up to date: it has edits that are not committed",
    );
    expect(brief).toContain(IN_PLACE_OPENING);
    expect(brief).not.toContain("Delivery:");
    expect(brief).not.toContain("open_change");
    expect(h.specs.at(-1)?.procedure).toEqual({ delivery: "none", rigor: "none" });
    expect(h.specs.at(-1)?.onOpenChange).toBeUndefined();

    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);
    h.ship("shipped2", "Ship the shop again");
    expect(await h.supervisor.settling.settle.settleTask("shipped2", "merge-pr")).toContain(
      `${repair.key} "${FOLDER_REPAIR_TITLE}" is already doing it.`,
    );
    expect(repairOf(h.tasks, h.repo.id)).toHaveLength(1);
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(2), REAL_GIT_WAIT);
    expect(h.crewmate.promptCalls[1]).toContain("Another merge, SHOP-");
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    await run(h.folder, "stash", "push", "-u", "-m", `${repair.key}: the captain's draft`);
    await run(h.folder, "pull", "--ff-only", "origin", "main");
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
    expect(h.tasks.timeline(repair.id)).toContainEqual(
      expect.objectContaining({
        text: folderUpToDateLine("main", h.merged),
        feed: true,
      }),
    );
    await h.supervisor.disposeAll();
  });

  /**
   * INF-14571: when the folder's fetch failed after a merge, the record kept
   * only "fetch-failed", so the repair could not tell a timeout from a git
   * error. The notice and the repair keep how the fetch failed, with git's
   * own line.
   */
  it("a merge whose fetch failed keeps how it failed on the notice, the repair and its brief", async () => {
    const h = await behindAfterMerge();
    rmSync(join(h.folder, "draft.txt"));
    const gone = join(scratchDir("infinitary-folder-gone-"), "gone.git");
    await run(h.folder, "remote", "set-url", "origin", gone);
    h.ship("shipped1", "Ship the shop");

    await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr");

    const fetch = {
      kind: "transport",
      said: `fatal: '${gone}' does not appear to be a git repository`,
    };
    const note = h.tasks.timeline("shipped1").find((event) => event.data?.folderRefresh);
    expect(note?.data?.folderRefresh).toMatchObject({ cause: "fetch-failed", fetch });
    const [repair] = repairOf(h.tasks, h.repo.id);
    expect(repair?.shape?.in_place).toMatchObject({ cause: "fetch-failed", fetch });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.crewmate.promptCalls[0]).toContain(
      `- How the fetch failed: git fetched nothing: it could not reach where the project lives, the sign-in was refused, the branch is not there, or the download broke; git said: ${fetch.said}`,
    );
    h.crewmate.finishPrompt();
    await vi.waitFor(
      () => expect(h.tasks.get(repair?.id ?? "")?.activity).toBe("idle"),
      REAL_GIT_WAIT,
    );
    await h.supervisor.disposeAll();
  });

  /**
   * INF-14995: a shared folder whose config said `core.bare=true` failed git
   * status, and the merge's notice said it had uncommitted edits, which it
   * did not. The notice says git could not read the folder, and the notice,
   * the repair, its brief and the update a standing repair is told keep
   * git's own line.
   */
  it("a merge whose folder git status cannot read says so, never edits, and keeps git's line", async () => {
    const h = await behindAfterMerge();
    rmSync(join(h.folder, "draft.txt"));
    await run(h.folder, "config", "core.bare", "true");
    h.ship("shipped1", "Ship the shop");

    const reply = await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr");

    const said = "fatal: this operation must be run in a work tree";
    expect(reply).toContain(
      "Merged, but your project's folder was not brought up to date: git could not read it.",
    );
    expect(reply).not.toContain("edits");
    const note = h.tasks.timeline("shipped1").find((event) => event.data?.folderRefresh);
    expect(note?.data?.folderRefresh).toMatchObject({ cause: "unreadable", status: { said } });
    const [repair] = repairOf(h.tasks, h.repo.id);
    if (!repair) throw new Error("no repair task was filed");
    expect(repair.shape?.in_place).toMatchObject({ cause: "unreadable", status: { said } });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.crewmate.promptCalls[0]).toContain(
      `- How reading the folder failed: git status failed; git said: ${said}`,
    );
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

    h.ship("shipped2", "Ship the shop again");
    await h.supervisor.settling.settle.settleTask("shipped2", "merge-pr");
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(2), REAL_GIT_WAIT);
    expect(h.crewmate.promptCalls[1]).toContain(
      `could not bring the folder up to date either: git could not read it (git status failed; git said: ${said}).`,
    );
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);
    await h.supervisor.disposeAll();
  });

  /**
   * INF-14571: a batch settles its changes one by one, and each asked for its
   * own fetch of the same folder. Once the first brought the folder past the
   * batch, the next fetches nothing: here where the project lives is gone
   * before it settles, so a fetch would refuse.
   */
  it("a batch's later change finds the folder already holding it and fetches nothing", async () => {
    const h = await behindAfterMerge();
    rmSync(join(h.folder, "draft.txt"));
    const clones = scratchDir("infinitary-folder-batch-");
    const other = join(clones, "clone");
    await git(clones, ["clone", h.remote, other]);
    await run(other, "commit", "--allow-empty", "-m", "feat: the batch's second change (#3)");
    await run(other, "push", "origin", "main");
    const second = await git(other, ["rev-parse", "HEAD"]);
    // Each change's receipt names its own commit on main, as a batch's does.
    const commitOf: Record<string, string> = { shipped1: h.merged, shipped2: second };
    h.mergePullRequest.mockImplementation(async (taskId: string) => ({
      ok: true,
      text: "Change is in on GitHub.",
      receipt: { head: commitOf[taskId] ?? "", sha: commitOf[taskId] ?? "" },
    }));
    h.ship("shipped1", "Ship the shop");
    h.ship("shipped2", "Ship the shop's second change");

    expect(await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr")).toContain(
      "The managed checkout is up to date.",
    );
    await run(h.folder, "remote", "set-url", "origin", join(clones, "gone.git"));
    expect(await h.supervisor.settling.settle.settleTask("shipped2", "merge-pr")).toContain(
      "The managed checkout is up to date.",
    );

    expect(await git(h.folder, ["rev-parse", "HEAD"])).toBe(second);
    expect(repairOf(h.tasks, h.repo.id)).toEqual([]);
    await h.supervisor.disposeAll();
  });

  it("the captain's merge click keeps the fact on the record, and its own line says it once", async () => {
    const h = await behindAfterMerge();
    h.ship("clicked1", "Ship the shop");
    const card = h.supervisor.addFirstmateCard({
      requiredActions: [],
      taskId: "clicked1",
      title: "Ready to merge",
      body: "Merge the shop change.",
      actions: [{ id: "merge", label: "Merge", effect: SETTLE_MERGE }],
    });
    h.supervisor.cardActions.act(card, "merge");

    // The merge closes the task first; the folder is read after it.
    await vi.waitFor(() => expect(repairOf(h.tasks, h.repo.id)).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.tasks.get("clicked1")).toMatchObject({ status: "done", closedReason: "merged" });
    const [repair] = repairOf(h.tasks, h.repo.id);
    if (!repair) throw new Error("no repair task was filed");
    const sentence = `Merged, but your project's folder was not brought up to date: it has edits that are not committed. Infinitary started ${repair.key} "${FOLDER_REPAIR_TITLE}" to do it.`;
    // INF-1845: the note is the task's keyed warning line beside the merge's own line.
    await vi.waitFor(
      () =>
        expect(
          h.tasks.timeline("clicked1").find((event) => event.data?.folderRefresh),
        ).toMatchObject({ text: sentence, feed: true }),
      REAL_GIT_WAIT,
    );
    expect(settleLines(h.tasks, "clicked1").filter((line) => line.includes(sentence))).toEqual([]);
    await vi.waitFor(() => expect(h.sessionSpecs.at(-1)?.cwd).toBe(h.folder), REAL_GIT_WAIT);
    await h.supervisor.disposeAll();
  });

  // INF-583: a repair filed because the folder named no default branch, or
  // had no origin, closes once its crewmate has fixed the folder, like any
  // other folder repair.
  it.each(["no-default-branch", "no-origin"] as const)(
    "a repair filed for %s has its crewmate name origin's default branch, and closes once it is named and the folder is current",
    async (cause) => {
      const h = await behindAfterMerge();
      rmSync(join(h.folder, "draft.txt"));
      if (cause === "no-origin") await run(h.folder, "remote", "remove", "origin");
      else await run(h.folder, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      h.ship("shipped1", "Ship the shop");

      await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr");

      const [repair] = repairOf(h.tasks, h.repo.id);
      if (!repair) throw new Error("no repair task was filed");
      expect(repair.shape?.in_place).toMatchObject({ cause, reach: h.merged });
      expect(repair.shape?.in_place).not.toHaveProperty("branch");
      await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
      const brief = h.crewmate.promptCalls[0] ?? "";
      expect(brief).toContain(
        "Make sure origin's HEAD names the default branch: `git remote set-head origin --auto` sets it from where the project lives",
      );
      if (cause === "no-origin") {
        expect(brief).toContain(`The folder has no remote called origin: add it at ${h.remote}`);
      }
      h.crewmate.finishPrompt();
      await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

      // A pull of the one branch brings the folder level but leaves origin's
      // HEAD unset, so the host still reads no default branch.
      if (cause === "no-origin") await run(h.folder, "remote", "add", "origin", h.remote);
      await run(h.folder, "pull", "--ff-only", "origin", "main");
      await h.supervisor.inPlaceWork.closeCurrentFolders();
      expect(h.tasks.get(repair.id)?.status).toBe("active");

      // The crewmate names it as its brief says; the host reads the folder
      // current and closes the task as settled, with its own line.
      await run(h.folder, "remote", "set-head", "origin", "--auto");
      await h.supervisor.inPlaceWork.closeCurrentFolders();
      expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
      expect(h.tasks.timeline(repair.id)).toContainEqual(
        expect.objectContaining({
          text: folderUpToDateLine("main", h.merged),
          feed: true,
        }),
      );
      await h.supervisor.disposeAll();
    },
  );
});

/**
 * Outside issues #1854 and #1978: a project kept only on this computer, with
 * no remote on purpose, whose task the first mate closed as merged naming the
 * commit already on the folder's main. The merge's folder refresh refused it
 * for having no origin and filed a repair that asked for origin's HEAD and
 * never closed. Expected, in the reporters' words as the intake read them: no
 * repair when the clean local branch already holds the commit, and any such
 * repair closing once it can see that.
 */
describe("a project kept only on this computer (#1854, #1978, real git)", {
  timeout: 60_000,
}, () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  const REAL_GIT_WAIT = { timeout: 20_000, interval: 25 };
  const run = (dir: string, ...args: string[]) =>
    git(dir, ["-c", "user.name=T", "-c", "user.email=t@l", ...args]);

  /** A project adopted from a folder with no remote, so it has no address. */
  async function localOnly() {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate, { realWorkspace: true });
    const project = gitRepo("notes");
    const { repo } = await h.repos.setup({ kind: "adopt", path: project.dir, name: "notes" });
    const repairs = () =>
      h.tasks.list().filter((row) => row.repoId === repo.id && isFolderRepair(row.shape?.in_place));
    return { ...h, crewmate, repo, folder: project.dir, repairs };
  }

  it("the first mate's merged close naming the commit on the folder's main leaves the folder as it is and files no repair", async () => {
    const h = await localOnly();
    expect(h.repo).toMatchObject({ origin: null, delivery: "local-only" });
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Write the first note",
      intent: intentOf("Write the first note"),
      repoId: h.repo.id,
    });
    await started;
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const task = h.tasks.get(taskId);
    if (!task?.worktreeDir) throw new Error("the task has no working copy");
    writeFileSync(join(task.worktreeDir, "first.md"), "The first note.\n");
    await run(task.worktreeDir, "add", "-A");
    await run(task.worktreeDir, "commit", "-q", "-m", "feat: write the first note");
    const head = await git(task.worktreeDir, ["rev-parse", "HEAD"]);
    h.crewmate.emit({ type: "assistant_delta", taskId, text: "Wrote first.md; it is committed." });
    h.crewmate.emit({ type: "turn_end", taskId });
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(taskId)?.activity).toBe("idle"), REAL_GIT_WAIT);
    // The work reaches the folder's main outside the app's own land.
    await run(h.folder, "merge", "-q", "--ff-only", task.branch);

    const closed = await h.supervisor.settling.done.close(taskId, {
      why: "merged",
      deliveredIn: head,
    });

    expect(closed.ok).toBe(true);
    expect(closed.text).not.toContain("folder was not brought up to date");
    expect(h.tasks.get(taskId)).toMatchObject({ status: "done", closedReason: "merged" });
    expect(h.tasks.timeline(taskId).filter((event) => event.data?.folderRefresh)).toEqual([]);
    expect(h.repairs()).toEqual([]);
    expect(await git(h.folder, ["remote"])).toBe("");
    expect(await git(h.folder, ["rev-parse", "main"])).toBe(head);
    await closedCopiesParked(h);
    await h.supervisor.disposeAll();
  });

  it("a repair an earlier version filed for it asks for no remote, and closes once the folder is clean on its branch at or past the merged version", async () => {
    const h = await localOnly();
    await run(h.folder, "commit", "--allow-empty", "-m", "feat: the merged change");
    const merged = await git(h.folder, ["rev-parse", "HEAD"]);
    seedTask(h.tasks, {
      id: "merged1",
      title: "Write the first note",
      status: "completed",
      repoId: h.repo.id,
    });
    const mergedTask = h.tasks.get("merged1");
    if (!mergedTask) throw new Error("the merged task was not seeded");
    // What a merged close filed before it skipped a project with no address.
    h.supervisor.inPlaceWork.fileFolderRepair(mergedTask, {
      refreshed: false,
      cause: "no-origin",
      reach: merged,
    });
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain("Where the project lives: nowhere; it is kept only on this computer");
    expect(brief).toContain("Add no remote: a project kept only on this computer needs none.");
    expect(brief).not.toContain("origin's HEAD");
    expect(brief).not.toContain("set-head");
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

    writeFileSync(join(h.folder, "draft.md"), "the captain's draft\n");
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    rmSync(join(h.folder, "draft.md"));
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
    expect(h.tasks.timeline(repair.id)).toContainEqual(
      expect.objectContaining({ text: folderUpToDateLine("main", merged), feed: true }),
    );
    expect(await git(h.folder, ["remote"])).toBe("");
    await h.supervisor.disposeAll();
  });

  // INF-15361: the repair a missing folder files compared the folder, once
  // back, with origin's branch, which such a folder never has, so it stayed
  // open, and its brief and closing line spoke of where the project lives.
  it("a repair for its missing folder asks for no clone or remote, and closes once the folder is back clean on its branch", async () => {
    const h = await localOnly();
    seedTask(h.tasks, {
      id: "second01",
      title: "Write the second note",
      status: "queued",
      repoId: h.repo.id,
    });
    // The folder sits on a drive that is not connected.
    const away = join(scratchDir("infinitary-unplugged-"), "notes");
    renameSync(h.folder, away);

    await h.supervisor.starts.dispatchQueuedTask("second01");
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(repair.shape?.in_place).toMatchObject({ cause: "missing", noticed: "start" });

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(`Goal: bring back the folder of notes at ${h.folder}`);
    expect(brief).toContain(
      `This project is kept only on this computer, so there is nothing to clone it from: never create, initialize or clone a folder at ${h.folder}, and add no remote.`,
    );
    expect(brief).not.toContain("where the project lives, as last read");
    expect(brief).not.toContain("level with");
    expect(brief).not.toContain("clone it again");
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    // The drive is connected again, with a stray edit in the folder.
    writeFileSync(join(away, "draft.md"), "the captain's draft\n");
    renameSync(away, h.folder);
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    rmSync(join(h.folder, "draft.md"));
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
    expect(h.tasks.timeline(repair.id)).toContainEqual(
      expect.objectContaining({
        text: "The project's folder is back: on main, with no uncommitted edits.",
        feed: true,
      }),
    );
    expect(await git(h.folder, ["remote"])).toBe("");
    await h.supervisor.disposeAll();
  });
});

/**
 * INF-572, the captain's words: "pass this evidence back to first mate and
 * ask it to figure out how to handle this kind of local inconsistencies".
 * The approved plan: a missing folder is called missing wherever work needs
 * it, refuses that work naming the folder and its repair, and the repair
 * starts above it; at each app start a clean folder behind on its default
 * branch is brought up to date, one with edits or its own commits gets the
 * repair, a missing one and one on another branch are left alone, and a
 * repair the captain closed comes back only once where the project lives moved on.
 */
describe("a project folder that is missing or behind (INF-572, real git)", {
  timeout: 60_000,
}, () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  const REAL_GIT_WAIT = { timeout: 20_000, interval: 25 };
  const run = (dir: string, ...args: string[]) =>
    git(dir, ["-c", "user.name=T", "-c", "user.email=t@l", ...args]);

  /** A project with an address, its folder level with origin, and a clone that merges "on the website". */
  async function project() {
    const crewmate = fakeCrewmate();
    const mergePullRequest = vi.fn(async () => ({ ok: true, text: "Change #2 is in on GitHub." }));
    const harness = setup(crewmate, { realWorkspace: true, mergePullRequest });
    const { repo: created } = await harness.repos.setup({ kind: "init", name: "shop" });
    const folder = created.path;
    await run(folder, "commit", "--allow-empty", "-m", "chore: start");
    const origins = scratchDir("infinitary-missing-origin-");
    const remote = join(origins, "origin.git");
    await git(origins, ["init", "--bare", "--initial-branch=main", remote]);
    await run(folder, "remote", "add", "origin", remote);
    await run(folder, "push", "-u", "origin", "main");
    await run(folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    // Merging is automatic, so the first mate's own merge goes through.
    const repo = harness.repos.configure(created.id, {
      origin: remote,
      delivery: "direct-pr",
      autonomy: true,
    });
    const clone = join(scratchDir("infinitary-missing-clone-"), "clone");
    await git(dirname(clone), ["clone", remote, clone]);
    const mergeOnWebsite = async (message: string) => {
      await run(clone, "commit", "--allow-empty", "-m", message);
      await run(clone, "push", "origin", "main");
      return git(clone, ["rev-parse", "HEAD"]);
    };
    const repairs = () =>
      harness.tasks.list().filter((row) => row.repoId === repo.id && row.shape?.in_place);
    const notes = () =>
      harness.events.flatMap((event) => (event.type === "firstmate_note" ? [event.text] : []));
    return { ...harness, crewmate, repo, folder, remote, mergeOnWebsite, repairs, notes };
  }

  it("a merge's update calls a deleted folder missing, and its repair starts above it and closes once the folder is back", async () => {
    const h = await project();
    seedTask(h.tasks, {
      id: "shipped1",
      title: "Ship the shop",
      status: "idle",
      repoId: h.repo.id,
      repoDir: h.folder,
    });
    rmSync(h.folder, { recursive: true, force: true });

    const reply = await h.supervisor.settling.settle.settleTask("shipped1", "merge-pr");

    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(reply).toContain(
      `Merged, but your project's folder was not brought up to date: it is missing. Infinitary started ${repair.key} "${FOLDER_REPAIR_TITLE}" to do it.`,
    );
    expect(repair.shape?.in_place).toMatchObject({ cause: "missing" });

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const parent = dirname(h.folder);
    expect(h.sessionSpecs.at(-1)?.cwd).toBe(parent);
    expect(h.tasks.get(repair.id)?.shape?.in_place).toMatchObject({ started_in: parent });
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(`Goal: bring back the folder of shop at ${h.folder}`);
    expect(brief).toContain(`your working directory is ${parent}`);
    expect(brief).toContain(`clone it again from there into exactly ${h.folder}`);
    expect(brief).toContain("In every other case change nothing and ask the captain on a card");
    expect(brief).toContain(`Where the project lives: ${h.remote}`);
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"), REAL_GIT_WAIT);

    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    await git(parent, ["clone", h.remote, h.folder]);
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
    expect(h.tasks.timeline(repair.id)).toContainEqual(
      expect.objectContaining({
        text: "The project's folder is back: clean, on main and level with origin's main.",
        feed: true,
      }),
    );
    await h.supervisor.disposeAll();
  });

  it("refuses a task starting on this computer while its folder is missing, naming the folder and the one repair", async () => {
    const h = await project();
    seedTask(h.tasks, {
      id: "header01",
      title: "Fix the header",
      status: "queued",
      repoId: h.repo.id,
    });
    seedTask(h.tasks, {
      id: "footer01",
      title: "Fix the footer",
      status: "queued",
      repoId: h.repo.id,
    });
    rmSync(h.folder, { recursive: true, force: true });

    await h.supervisor.starts.dispatchQueuedTask("header01");
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    const header = h.tasks.get("header01");
    expect(header?.status).toBe("open");
    expect(couldNotStartOf(header)).toContain(
      `Your project's folder ${h.folder} is missing, so this task cannot start on this computer. Infinitary started ${repair.key} "${FOLDER_REPAIR_TITLE}" to bring it back.`,
    );
    expect(repair.shape?.in_place).toMatchObject({
      cause: "missing",
      noticed: "start",
      after: header?.key,
    });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.crewmate.promptCalls[0]).toContain(
      `When ${header?.key} was starting on this computer`,
    );

    await h.supervisor.starts.dispatchQueuedTask("footer01");
    expect(couldNotStartOf(h.tasks.get("footer01"))).toContain(
      `${repair.key} "${FOLDER_REPAIR_TITLE}" is already bringing it back.`,
    );
    expect(h.repairs()).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  // INF-584: the plan assumed folder work (INF-567's in_folder) is refused
  // the same way, rather than starting its crewmate in a folder that is gone.
  it("refuses folder work starting while its folder is missing, with the same words, and files the one repair", async () => {
    const h = await project();
    const folderRepairs = () =>
      h.tasks
        .list()
        .filter((row) => row.repoId === h.repo.id && isFolderRepair(row.shape?.in_place));
    const intent = {
      goal: "Bring the shop folder up to date with main.",
      userWords: "bring the shop folder up to date",
      constraints: [],
    };
    const queued = h.supervisor.intake.plan({
      title: "Tidy the shop folder",
      intent,
      repoId: h.repo.id,
      shape: { in_folder: true },
    });
    rmSync(h.folder, { recursive: true, force: true });

    // The spawn answers before its start runs (INF-3060): the refusal
    // reaches the first mate in the same words, and the task stays open
    // for its go, never behind the captain's decision (the captain's answer
    // on INF-3075's review).
    const refused = await h.supervisor.intake.commission({
      title: "Update the shop folder",
      intent,
      repoId: h.repo.id,
      shape: { in_folder: true },
    });
    await refused.started;
    const missing = `Your project's folder ${h.folder} is missing, so this task cannot start on this computer. Infinitary started `;
    expect(
      h.ops.find(
        (line) => line.includes(`task ${refused.taskId} `) && line.includes("could not start"),
      ),
    ).toContain(missing);
    expect(h.tasks.get(refused.taskId)).toMatchObject({
      status: "open",
      gate: null,
      startPolicy: "on-request",
      startNotice: expect.stringContaining(JSON.stringify(missing).slice(1, -1)),
    });
    const [repair] = folderRepairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(repair).toMatchObject({ title: FOLDER_REPAIR_TITLE });
    expect(repair.shape?.in_place).toMatchObject({ cause: "missing", noticed: "start" });

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.sessionSpecs.at(-1)?.cwd).toBe(dirname(h.folder));
    expect(h.crewmate.promptCalls[0]).toContain(
      `Goal: bring back the folder of shop at ${h.folder}`,
    );

    await h.supervisor.starts.dispatchQueuedTask(queued.id);
    const waiting = h.tasks.get(queued.id);
    expect(waiting?.status).toBe("open");
    expect(couldNotStartOf(waiting)).toContain(
      `Your project's folder ${h.folder} is missing, so this task cannot start on this computer. ${repair.key} "${FOLDER_REPAIR_TITLE}" is already bringing it back.`,
    );
    expect(folderRepairs()).toHaveLength(1);
    expect(h.sessionSpecs.map((spec) => spec.cwd)).not.toContain(h.folder);
    await h.supervisor.disposeAll();
  });

  // INF-585: a repair that started above its missing folder and then failed
  // to start handed that folder to the working copy's removal, which deleted
  // it with every project beside it. Its goal: that folder stays untouched.
  it("a repair that started above its missing folder and fails to start leaves that folder and the projects beside it as they were", async () => {
    const h = await project();
    const parent = dirname(h.folder);
    const blog = join(parent, "blog");
    mkdirSync(blog);
    writeFileSync(join(blog, "post.md"), "# The captain's draft\n");
    const untouched = () =>
      expect(readFileSync(join(blog, "post.md"), "utf8")).toBe("# The captain's draft\n");
    seedTask(h.tasks, {
      id: "header01",
      title: "Fix the header",
      status: "queued",
      repoId: h.repo.id,
    });
    const moved = join(scratchDir("infinitary-moved-"), "shop");
    renameSync(h.folder, moved);
    const unchecked = new Error("This custom connection needs its checked account.");
    h.sessions.open.mockRejectedValueOnce(unchecked);

    await h.supervisor.starts.dispatchQueuedTask("header01");
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    await vi.waitFor(
      () => expect(couldNotStartOf(h.tasks.get(repair.id))).toBeDefined(),
      REAL_GIT_WAIT,
    );
    expect(h.sessions.open.mock.calls[0]?.[0].cwd).toBe(parent);
    untouched();

    h.repos.configure(h.repo.id, { path: moved });
    h.sessions.open.mockRejectedValueOnce(unchecked);
    await h.supervisor.starts.dispatchQueuedTask(repair.id, { requested: { by: "captain" } });
    expect(h.sessions.open).toHaveBeenCalledTimes(2);
    expect(couldNotStartOf(h.tasks.get(repair.id))).toContain(unchecked.message);
    untouched();
    expect(await git(moved, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    await h.supervisor.disposeAll();
  });

  // INF-757: once the captain named a moved folder's new place, the standing
  // repair kept starting in the folder above the old one while its brief
  // named the new folder. Its goal: it starts in the folder the captain named.
  it("a repair that started above its missing folder starts in the folder the captain names for it", async () => {
    const h = await project();
    const parent = dirname(h.folder);
    seedTask(h.tasks, {
      id: "header01",
      title: "Fix the header",
      status: "queued",
      repoId: h.repo.id,
    });
    const moved = join(scratchDir("infinitary-moved-"), "shop");
    renameSync(h.folder, moved);
    h.sessions.open.mockRejectedValueOnce(
      new Error("This custom connection needs its checked account."),
    );

    await h.supervisor.starts.dispatchQueuedTask("header01");
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    await vi.waitFor(
      () => expect(couldNotStartOf(h.tasks.get(repair.id))).toBeDefined(),
      REAL_GIT_WAIT,
    );
    expect(h.sessions.open.mock.calls[0]?.[0].cwd).toBe(parent);

    const named = h.repos.configure(h.repo.id, { path: moved }).path;
    await h.supervisor.starts.dispatchQueuedTask(repair.id, { requested: { by: "captain" } });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.sessions.open.mock.calls[1]?.[0].cwd).toBe(named);
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(`- Folder: ${named}`);
    expect(brief).toContain(`your working directory is ${named}, the project's folder itself`);
    // A resume of this conversation opens where it started, not above the old folder.
    expect(h.tasks.get(repair.id)?.shape?.in_place).not.toHaveProperty("started_in");
    expect(h.tasks.get(repair.id)?.repoDir).toBe(named);
    await h.supervisor.disposeAll();
  });

  it("refuses a merge into a folder that is missing, and files its repair", async () => {
    const h = await project();
    h.repos.configure(h.repo.id, { delivery: "local-only" });
    seedTask(h.tasks, {
      id: "landed01",
      title: "Land the shop",
      status: "idle",
      repoId: h.repo.id,
      repoDir: h.folder,
      branch: "fm/task-landed01",
    });
    rmSync(h.folder, { recursive: true, force: true });

    const reply = await h.supervisor.settling.settle.settleTask("landed01", "land");

    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(reply).toContain(
      `Your project's folder ${h.folder} is missing, so nothing can be merged into it.`,
    );
    expect(h.tasks.get("landed01")?.status).not.toBe("done");
    expect(repair.shape?.in_place).toMatchObject({ cause: "missing", noticed: "land" });
    await h.supervisor.disposeAll();
  });

  it("at app start brings a clean folder up to date, files the repair for one with edits, and leaves one on another branch or missing", async () => {
    const h = await project();
    const first = await h.mergeOnWebsite("feat: merged on the website (#3)");
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    expect(await git(h.folder, ["rev-parse", "HEAD"])).toBe(first);
    expect(h.notes()).toEqual([
      "The folder of shop was behind where the project lives; Infinitary brought its main up to date.",
    ]);
    expect(h.repairs()).toEqual([]);

    const second = await h.mergeOnWebsite("feat: another merge (#4)");
    await run(h.folder, "checkout", "-b", "spike");
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    expect(await git(h.folder, ["rev-parse", "main"])).toBe(first);
    expect(h.repairs()).toEqual([]);

    await run(h.folder, "checkout", "main");
    writeFileSync(join(h.folder, "draft.txt"), "the captain's draft\n");
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(repair.shape?.in_place).toMatchObject({
      cause: "dirty",
      noticed: "app-start",
      branch: "main",
      remote: second,
    });
    expect(repair.prompt).toContain("When the app started and read where the project lives");
    expect(h.notes()).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  it("at app start leaves a missing folder for the work that next needs it", async () => {
    const h = await project();
    await h.mergeOnWebsite("feat: merged on the website (#3)");
    rmSync(h.folder, { recursive: true, force: true });
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    expect(h.repairs()).toEqual([]);
    expect(h.notes()).toEqual([]);
    await h.supervisor.disposeAll();
  });

  it("files a repair the captain closed again only once where the project lives has moved on", async () => {
    const h = await project();
    await h.mergeOnWebsite("feat: merged on the website (#3)");
    await run(h.folder, "commit", "--allow-empty", "-m", "chore: the captain's own commit");
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    const [closed] = h.repairs();
    if (!closed) throw new Error("no repair task was filed");
    expect(closed.shape?.in_place).toMatchObject({ cause: "diverged" });
    h.tasks.close(closed.id, { status: "dropped", reason: "cancelled", actor: "captain" });

    // The next start: nothing moved where the project lives, so nothing is filed.
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    expect(h.repairs()).toHaveLength(1);

    const moved = await h.mergeOnWebsite("feat: a later merge (#5)");
    await h.supervisor.inPlaceWork.checkFoldersAtStart();
    const again = h.repairs().filter((row) => row.id !== closed.id);
    expect(again).toHaveLength(1);
    expect(again[0]?.shape?.in_place).toMatchObject({ cause: "diverged", remote: moved });
    await h.supervisor.disposeAll();
  });
});

/**
 * INF-549's sibling, the captain's words: "Yes, as its own small change after
 * this one, with a brief that says close the pull request or report why not".
 * A discard whose pull request GitHub would not close files and starts the
 * same kind of in-place task, which reads and writes where the project lives
 * and closes once the host reads that pull request closed.
 */
describe("a discard that leaves its pull request open (INF-549's sibling)", () => {
  const refused = "Resource not accessible by integration";

  async function discardRefused() {
    const crewmate = fakeCrewmate();
    let state: ForgePull["state"] = "open";
    const forge = {
      kind: "github",
      host: "github.com",
      place: "GitHub",
      hasChecks: true,
      changeFor: vi.fn(async (branch: string) => ({
        number: 9,
        branch,
        headSha: "abc",
        url: null,
      })),
      close: vi.fn(async () => {
        throw new ForgeError("refused", refused);
      }),
      pull: vi.fn(async (number: number) => ({
        number,
        state,
        merged: false,
        headSha: "abc",
        base: "main",
        readiness: { kind: "unknown" },
      })),
      label: () => "#9",
      url: () => "https://github.com/acme/shop/pull/9",
    } as unknown as Forge;
    let delivery: ChangeDelivery;
    const githubWrite = vi.fn(async () => "200 OK");
    const githubRead = vi.fn(async () => "200 OK");
    const harness = setup(crewmate, {
      closePullRequest: (id) => delivery.merges.close(id),
      readPull: (id, number) => delivery.merges.pullState(id, number),
      githubRead,
      githubWrite,
    });
    delivery = createChangeDelivery({
      tasks: harness.tasks,
      repos: harness.repos,
      forgeFor: () => forge,
    });
    const { repo } = await harness.repos.setup({ kind: "init", name: "shop" });
    harness.repos.configure(repo.id, { delivery: "direct-pr" });
    const { taskId } = await harness.supervisor.intake.commission({
      title: "An idea the captain dropped",
      intent: intentOf("try the new meter"),
      repoId: repo.id,
    });
    seedDelivery(harness.tasks, taskId, {
      prNumber: 9,
      prUrl: "https://github.com/acme/shop/pull/9",
    });
    await tick();
    crewmate.finishPrompt();
    await tick();
    const repairs = () => harness.tasks.list().filter((row) => row.shape?.in_place);
    const closeOnGitHub = () => {
      state = "closed";
    };
    return { ...harness, crewmate, repo, taskId, repairs, closeOnGitHub, forge, githubWrite };
  }

  it("the first mate's discard files and starts a task that closes the pull request or says why not, and it closes once the pull request is closed", async () => {
    const h = await discardRefused();

    const reply = await h.supervisor.settling.settle.settleTask(h.taskId, "discard");

    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    const sentence = `Infinitary started ${repair.key} "${PULL_REPAIR_TITLE}" to close it.`;
    expect(reply).toContain(sentence);
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "dropped", closedReason: "discarded" });
    // The discarded task's record keeps the fact, as an Activity line of its own.
    const note = h.tasks.timeline(h.taskId).find((event) => event.data?.pullRepair);
    expect(note).toMatchObject({
      text: `Its pull request is still open where the project lives: ${plainProblem(refused)}. ${sentence}`,
      feed: true,
      data: expect.objectContaining({ problem: refused }),
    });
    // The first mate still reads what GitHub said.
    expect(reply).toContain(`Could not close PR: ${refused}`);
    expect(repair).toMatchObject({ title: PULL_REPAIR_TITLE, startPolicy: "when-ready" });

    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(2));
    expect(h.sessionSpecs.at(-1)?.cwd).toBe(h.repo.path);
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "active", worktreeDir: "", branch: "" });
    const brief = h.crewmate.promptCalls[1] ?? "";
    expect(brief).toContain("close the pull request #9 (https://github.com/acme/shop/pull/9)");
    expect(brief).toContain("or report why it cannot be closed");
    expect(brief).toContain(`What the project's host answered: ${refused}`);
    expect(brief).toContain(IN_PLACE_OPENING);
    expect(brief).not.toContain("Delivery:");
    expect(brief).not.toContain("open_change");
    const spec = h.specs.at(-1);
    expect(spec?.procedure).toEqual({ delivery: "none", rigor: "none" });
    expect(spec?.onOpenChange).toBeUndefined();
    expect(spec?.onCheckChange).toBeUndefined();
    expect(spec?.onGithubWrite).toBeDefined();
    expect(spec?.onGithubRead).toBeDefined();
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(repair.id)?.activity).toBe("idle"));

    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)?.status).toBe("active");

    h.closeOnGitHub();
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(repair.id)).toMatchObject({ status: "done", closedReason: "finished" });
    expect(h.tasks.timeline(repair.id)).toContainEqual(
      expect.objectContaining({
        text: "The pull request #9 is closed where the project lives.",
        feed: true,
      }),
    );
    await h.supervisor.disposeAll();
  });

  it("the captain's discard click says it once on the feed, and a second try at the same pull request files nothing new", async () => {
    const h = await discardRefused();

    await h.supervisor.settling.settle.requestDiscard(h.taskId);

    const [repair] = h.repairs();
    if (!repair) throw new Error("no repair task was filed");
    expect(settleLines(h.tasks, h.taskId)).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^Discarded\\. Its pull request is still open where the project lives: .+\\. Infinitary started ${repair.key} "${PULL_REPAIR_TITLE}" to close it\\.$`,
        ),
      ),
    );
    const note = h.tasks.timeline(h.taskId).find((event) => event.data?.pullRepair);
    expect(note).toMatchObject({ feed: false });

    const discarded = h.tasks.get(h.taskId);
    if (!discarded) throw new Error("the discarded task is gone");
    expect(h.supervisor.inPlaceWork.filePullRepair(discarded, refused)).toMatchObject({
      record: { id: repair.id },
      filed: false,
    });
    expect(h.repairs()).toHaveLength(1);
    await h.supervisor.disposeAll();
  });
});

/**
 * INF-567, the captain's words: "hmm this is because we set this up on my
 * macbook? pass this evidence back to first mate and ask it to figure out
 * how to handle this kind of local inconsistencies". His approved plan,
 * direction A: a task the first mate declares as folder work runs on the
 * computer keeping the folder, inside it, shipping nothing, even when the
 * project's Runs on names another computer.
 */
describe("work the first mate declares in a project's folder (INF-567, real git)", {
  timeout: 60_000,
}, () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  const REAL_GIT_WAIT = { timeout: 8_000, interval: 25 };
  const MINI = "mini-device";

  /** A project whose Runs on is the Mac mini, which is out of reach, as INB-9's was set. */
  async function runsOnTheMini() {
    const crewmate = fakeCrewmate();
    const machines = {
      computers: () => [MINI],
      ready: () => false,
      nameOf: () => "Kun's Mac mini",
      placeOf: () => signInPlace({ name: "Kun's Mac mini", onThisMac: false }),
      signInWait: () => undefined,
    } as unknown as CrewMachines;
    const harness = setup(crewmate, { realWorkspace: true, machines });
    const { repo } = await harness.repos.setup({ kind: "init", name: "business" });
    await git(repo.path, [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@l",
      "commit",
      "--allow-empty",
      "-m",
      "chore: start",
    ]);
    const remote = join(scratchDir("infinitary-folder-work-origin-"), "origin.git");
    await git(dirname(remote), ["init", "--bare", "--initial-branch=main", remote]);
    harness.repos.configure(repo.id, { origin: remote, delivery: "direct-pr" });
    harness.repos.setRunsOn(repo.id, MINI);
    return { ...harness, crewmate, repo };
  }

  const intent = (goal: string) => ({
    goal,
    userWords: "bring the business folder up to date",
    constraints: [],
  });

  it("starts on this computer inside the folder with no delivery line, while an ordinary task of the project waits for the Mac mini", async () => {
    const h = await runsOnTheMini();

    const ordinary = await h.supervisor.intake.commission({
      title: "Edit the one-pager",
      intent: intent("Edit the one-pager."),
      repoId: h.repo.id,
    });
    // The spawn answers before its start runs (INF-3060); the start waits.
    await ordinary.started;
    expect(h.tasks.get(ordinary.taskId)).toMatchObject({ status: "open", deviceId: MINI });

    const folder = await h.supervisor.intake.commission({
      title: "Bring the business folder up to date",
      intent: intent("Bring the business folder up to date with main."),
      repoId: h.repo.id,
      shape: { in_folder: true },
    });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.tasks.get(folder.taskId)).toMatchObject({
      status: "active",
      deviceId: null,
      worktreeDir: "",
      branch: "",
    });
    expect(h.tasks.get(folder.taskId)?.shape?.in_place).toEqual({ folder: true });
    expect(h.sessionSpecs.at(-1)?.cwd).toBe(h.repo.path);
    const brief = h.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(`the folder of business at ${h.repo.path} itself`);
    expect(brief).not.toContain("Delivery:");
    expect(h.specs.at(-1)?.procedure).toEqual({ delivery: "none", rigor: "none" });
    expect(h.specs.at(-1)?.onOpenChange).toBeUndefined();
    // A crewmate on the computer keeping the folder is told the captain's
    // computers and that it runs there (INF-992: "make sure crewmates are
    // aware of the machines the user has").
    expect(h.specs.at(-1)?.computers).toEqual({ workers: [{ name: "Kun's Mac mini" }] });
    // Its first turn carries them, outside its stamped prompt.
    expect(brief).toContain(crewmateComputersNote({ workers: [{ name: "Kun's Mac mini" }] }));
    expect(h.sessionSpecs.at(-1)?.instructions.base).not.toContain("The captain's computers");
    // The first mate reads each task's computer (INF-992), the one the
    // queued task waits for and this one for the folder work.
    expect(h.supervisor.facts.crewStatus(ordinary.taskId)[0]?.computer).toBe("Kun's Mac mini");
    expect(h.supervisor.facts.crewStatus(folder.taskId)[0]?.computer).toBe("this computer");

    // The host's folder-repair closing never reads this task.
    await h.supervisor.inPlaceWork.closeCurrentFolders();
    expect(h.tasks.get(folder.taskId)?.status).toBe("active");
    await h.supervisor.disposeAll();
  });

  it("plans folder work with the same shape and brief, and refuses a Runs on beside it", async () => {
    const h = await runsOnTheMini();
    const planned = h.supervisor.intake.plan({
      title: "Bring the business folder up to date",
      intent: intent("Bring the business folder up to date with main."),
      repoId: h.repo.id,
      shape: { in_folder: true },
    });
    expect(planned.shape?.in_place).toEqual({ folder: true });
    expect(planned.prompt).toContain(IN_PLACE_OPENING);
    expect(planned.prompt).not.toContain("Delivery:");
    await expect(
      h.supervisor.intake.commission({
        title: "Folder work on the mini",
        intent: intent("Bring the business folder up to date with main."),
        repoId: h.repo.id,
        shape: { in_folder: true, runs_on_ask: MINI },
      }),
    ).rejects.toThrow("omit runs_on_ask");
    await h.supervisor.disposeAll();
  });
});
