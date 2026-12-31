import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { keepAwayCopies, letGoOf } from "./awayCopies";
import { cleanupsSettled, git } from "./git";

/**
 * The rule (issue #3590: a folder a person moved away and put back was no
 * repository any more, since the app had pruned the project meanwhile): a
 * prune the app runs never removes what git holds of an open task's working
 * copy whose folder is away, and still removes every other missing copy's.
 * No lock of the app's own outlasts the prune, since git moves and removes
 * no locked copy, and a lock a person made stays as they wrote it.
 * A bounded check: every combination below, each copy made by real git, a
 * whole project of them pruned at once by each prune the app runs, under
 * each way git writes a copy's path. The expected answer is worked out from
 * what the case made, never from the code's own reading.
 */

// Integration budget (docs/test-cohorts/away-copies.md): real git, 72 copies
// made one after another in each of four projects side by side.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const FOLDERS = ["stands", "away", "another worktree there", "a plain folder there"] as const;
const TASKS = ["open", "closed", "cannot be read"] as const;
const LOCKS = ["none", "left by a prune cut short", "a person's"] as const;

type Case = {
  id: string;
  folder: (typeof FOLDERS)[number];
  task: (typeof TASKS)[number];
  lock: (typeof LOCKS)[number];
  /** The app itself took this copy away, though its task may still be open. */
  letGo: boolean;
};

const cases: Case[] = FOLDERS.flatMap((folder) =>
  TASKS.flatMap((task) =>
    LOCKS.flatMap((lock) => [false, true].map((letGo) => ({ folder, task, lock, letGo }))),
  ),
).map((one, index) => ({ id: `task${index}`, ...one }));

const PERSONS = "on the drive in the studio\n";
const OURS = "Infinitary: this task's folder is away\n";

/** Whether git still holds the copy after the prune; undefined where git picks which of two worktrees at one place it forgets. */
function kept({ folder, task, lock, letGo }: Case): boolean | undefined {
  if (folder === "stands" || lock === "a person's") return true;
  if (task !== "closed" && !letGo) return true;
  return folder === "another worktree there" ? undefined : false;
}

/** Git as a person runs it, outside the app. */
async function byHand(dir: string, ...args: string[]): Promise<string> {
  const as = ["-c", "user.name=Away", "-c", "user.email=away@test", "-C", dir];
  return (await promisify(execFile)("git", [...as, ...args])).stdout.trim();
}

/** What git holds of the copy: its folder under the project's `.git/worktrees`, by the copy's own link. */
const heldBy = (copy: string) =>
  readFileSync(join(copy, ".git"), "utf8").replace("gitdir:", "").trim();

async function run(prune: "a start's" | "the cleanup's", relative: boolean): Promise<string[]> {
  const root = scratchDir("infinitary-away-copies-");
  const [project, copies, aside] = ["project", "copies", "aside"].map((name) => join(root, name));
  if (!project || !copies || !aside) throw new Error("no folders");
  for (const dir of [copies, aside]) mkdirSync(dir);
  await byHand(root, "init", "--quiet", "--initial-branch=main", project);
  await byHand(project, "config", "worktree.useRelativePaths", String(relative));
  await byHand(project, "commit", "--quiet", "--allow-empty", "-m", "first");

  const ofTask = new Map(cases.map((one) => [one.id, one.task]));
  keepAwayCopies(copies, (dir) => {
    const task = ofTask.get(basename(dir));
    if (task === "cannot be read") throw new Error("the record cannot be read");
    return task === "open";
  });

  const admins = new Map<string, string>();
  for (const { id, folder, lock, letGo } of cases) {
    const copy = join(copies, id);
    await byHand(project, "worktree", "add", "--quiet", "-b", id, copy);
    const admin = join(project, ".git", "worktrees", id);
    expect(basename(heldBy(copy))).toBe(id);
    admins.set(id, admin);
    if (folder !== "stands") renameSync(copy, join(aside, id));
    if (folder === "a plain folder there") mkdirSync(copy);
    if (folder === "another worktree there") {
      const other = join(root, `other-${id}`);
      await byHand(project, "worktree", "add", "--quiet", "-b", `other-${id}`, other);
      renameSync(other, copy);
      await byHand(project, "worktree", "repair", copy);
    }
    if (lock !== "none")
      writeFileSync(join(admin, "locked"), lock === "a person's" ? PERSONS : OURS);
    if (letGo) await letGoOf(copy);
  }

  if (prune === "a start's") await git(project, ["worktree", "prune"]);
  else {
    // Due at once, and with no wait for a copy missing only since now.
    await byHand(project, "config", "gc.worktreePruneExpire", "now");
    await byHand(project, "config", "maintenance.strategy", "gc");
    await byHand(project, "config", "gc.autoPackLimit", "1");
    await byHand(project, "config", "fetch.unpackLimit", "1");
    const origin = join(root, "origin.git");
    await byHand(root, "clone", "--quiet", "--bare", project, origin);
    await byHand(project, "remote", "add", "origin", origin);
    for (const message of ["second", "third", "fourth"]) {
      const tree = await byHand(origin, "rev-parse", "main^{tree}");
      const next = await byHand(origin, "commit-tree", tree, "-p", "main", "-m", message);
      await byHand(origin, "update-ref", "refs/heads/main", next);
      if (message !== "fourth")
        await byHand(project, "-c", "maintenance.auto=false", "fetch", "--quiet", "origin");
    }
    await git(project, ["fetch", "--quiet", "origin"]);
    await cleanupsSettled();
  }

  const wrong: string[] = [];
  const back: Promise<void>[] = [];
  for (const one of cases) {
    const admin = admins.get(one.id) ?? "";
    const there = existsSync(admin);
    const expected = kept(one);
    const say = (what: string) =>
      wrong.push(
        `${prune} prune, ${relative ? "relative" : "full"} paths, ${JSON.stringify(one)}: ${what}`,
      );
    if (expected !== undefined && there !== expected) say(there ? "still held" : "forgotten");
    if (!there) continue;
    const lock = existsSync(join(admin, "locked")) && readFileSync(join(admin, "locked"), "utf8");
    if (lock !== (one.lock === "a person's" ? PERSONS : false)) say(`lock reads ${lock}`);
    if (!expected) continue;
    // Back at its place, it is the copy it was, on its own branch.
    const copy = join(copies, one.id);
    if (one.folder !== "stands") {
      rmSync(copy, { recursive: true, force: true });
      renameSync(join(aside, one.id), copy);
    }
    back.push(
      byHand(copy, "branch", "--show-current").then((branch) => {
        if (branch !== one.id) say("not its own branch once back");
      }),
    );
  }
  await Promise.all(back);
  return wrong;
}

it("keeps an open task's away copy through every prune the app runs, and no other missing one", async () => {
  onTestFinished(() => cleanupsSettled());
  const wrong = await Promise.all([
    run("a start's", false),
    run("a start's", true),
    run("the cleanup's", false),
    run("the cleanup's", true),
  ]);
  expect(wrong.flat()).toEqual([]);
});
