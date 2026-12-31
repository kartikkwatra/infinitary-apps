import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLACE_SAID } from "@shared/deviceNames";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { beforeEach, expect, it, vi } from "vitest";
import { computerMoveHome, MINI } from "../../../tests/helpers/computerMoveHome";
import { copyWhole, holdCopy } from "../../../tests/helpers/copyInUse";
import { git } from "../workspace/git";

/**
 * Intent (#3565, "App change"): the copy here that a task's move left, or
 * that an unfinished move made, stays whole while a program is using it, and
 * what the program wrote meanwhile is saved, and named on the task's record,
 * before a later try removes it. Real git; on Windows a real program works
 * in the copy.
 */

// Integration budget (docs/test-cohorts/copy-in-use.md): real git, and on Windows a program's start.
vi.setConfig({ testTimeout: 120_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const { startedHere } = computerMoveHome();
const GIT_WAIT = { timeout: 30_000, interval: 25 };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

type Home = Awaited<ReturnType<typeof startedHere>>;

const moveOf = (h: Home) => h.tasks.get(h.taskId)?.shape?.computer_move;

/** The program writes on, ends, and a later try finds the copy free: it goes, and the record names its save. */
async function goesWithItsSave(h: Home, cwd: string, free: () => Promise<void>, movedAt: number) {
  writeFileSync(join(cwd, "notes.md"), "thought it through\n");
  await free();
  await h.supervisor.watch.sweepGates(Date.now());
  await vi.waitFor(() => expect(moveOf(h)).toBeUndefined(), GIT_WAIT);
  expect(existsSync(cwd)).toBe(false);
  const ref = `refs/infinitary/away-copy/${h.taskId}/${movedAt}`;
  expect(await git(h.repo.path, ["show", `${ref}:notes.md`])).toBe("thought it through");
  expect(h.tasks.timeline(h.taskId).map((event) => event.data?.said)).toContainEqual({
    m: "recordNoteAwayCopyRemovedSaved",
    a: { computer: PLACE_SAID.this, here: PLACE_SAID.here, ref },
  });
}

it("saves what a program wrote in the copy a task left here before a later try removes it", async () => {
  const h = await startedHere();
  const free = await holdCopy(h.cwd);
  const before = await copyWhole(h.cwd);
  expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
  h.crewmate.finishPrompt();
  await vi.waitFor(() => expect(moveOf(h)?.problem).toBeDefined(), GIT_WAIT);
  expect(moveOf(h)?.phase).toBe("retiring");
  expect(await copyWhole(h.cwd)).toEqual(before);

  await goesWithItsSave(h, h.cwd, free, moveOf(h)?.at ?? 0);
});

it("leaves no save behind when the first try removes the copy", async () => {
  const h = await startedHere();
  expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
  h.crewmate.finishPrompt();
  await vi.waitFor(() => {
    expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
    expect(moveOf(h)).toBeUndefined();
  }, GIT_WAIT);
  expect(existsSync(h.cwd)).toBe(false);
  expect(await git(h.repo.path, ["for-each-ref", "refs/infinitary/away-copy/"])).toBe("");
});

it("saves what a program wrote in the copy an unfinished move made here before a later try removes it", async () => {
  const h = await startedHere();
  expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
  h.crewmate.finishPrompt();
  await vi.waitFor(() => {
    expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
    expect(moveOf(h)).toBeUndefined();
  }, GIT_WAIT);
  // A move back that made its copy here, then did not finish.
  const cwd = join(h.paths.worktreesDir, h.taskId);
  await git(h.repo.path, ["worktree", "add", "--quiet", "-B", h.branch, cwd]);
  const free = await holdCopy(cwd);
  const before = await copyWhole(cwd);
  const movedAt = 1_797_600_000_000;
  h.tasks.placement.setComputerMove(h.taskId, {
    from: MINI,
    to: RUNS_ON_THIS_MAC,
    at: movedAt,
    by: "captain",
    phase: "undoing",
  });
  await h.supervisor.watch.sweepGates(Date.now());
  expect(moveOf(h)?.phase).toBe("undoing");
  expect(await copyWhole(cwd)).toEqual(before);

  await goesWithItsSave(h, cwd, free, movedAt);
});
