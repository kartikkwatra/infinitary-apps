import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { copyWhole, holdCopy } from "../../../tests/helpers/copyInUse";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";
import { git } from "../workspace/git";

/**
 * Intent (#3565, "App change"): an app start and a task's close leave a
 * working copy a program is using whole, say in the feed that it is in use
 * and will be tried again, and a later start removes it. Real git and the
 * real workspace; on Windows a real program works in the copy.
 */

// Integration budget (docs/test-cohorts/copy-in-use.md): real git, and on Windows a program's start.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const GIT_WAIT = { timeout: 30_000 };

function world() {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const harness = setup(fakeCrewmate(), { realWorkspace: true });
  const workspace = harness.realWorkspace;
  if (!workspace) throw new Error("The harness has no real workspace.");
  const copyFor = async (id: string) => {
    const copy = await workspace.createTaskWorktree(id);
    writeFileSync(join(copy.cwd, ".gitignore"), ".env\n");
    writeFileSync(join(copy.cwd, ".env"), "PORT=4000\n");
    return copy;
  };
  const start = async () => {
    await harness.supervisor.watch.reconcileFleetHygiene();
    await workspace.poolSettled();
    await workspace.deletionsSettled();
  };
  const said = () =>
    harness.events.flatMap((event) => (event.type === "firstmate_note" ? [event.text] : []));
  return { ...harness, workspace, copyFor, start, said };
}

it("a start leaves a folder no task explains whole while a program is in it, says so, and a later start removes it", async () => {
  const { copyFor, start, said, paths } = world();
  const copy = await copyFor("a1b2c3d4");
  const before = await copyWhole(copy.cwd);
  const free = await holdCopy(copy.cwd);

  await start();

  expect(await copyWhole(copy.cwd)).toEqual(before);
  expect(said()).toEqual([
    "1 working copy is in use, so nothing in it was deleted: a1b2c3d4. The app tries again the next time it starts.",
  ]);

  await free();
  await start();
  expect(existsSync(copy.cwd)).toBe(false);
  expect(await git(paths.defaultWorkspaceDir, ["branch", "--list", copy.branch])).toBe("");
  expect(said()).toHaveLength(1);
});

it("a task closed while a program is in its copy keeps the copy whole, tells it, and a later start removes it", async () => {
  const { supervisor, tasks, inbox, copyFor, start, said } = world();
  const copy = await copyFor("b2c3d4e5");
  const before = await copyWhole(copy.cwd);
  seedTask(tasks, {
    id: "b2c3d4e5",
    title: "Correct the meter",
    status: "idle",
    worktreeDir: copy.cwd,
    branch: copy.branch,
    repoDir: copy.repoDir,
  });
  const free = await holdCopy(copy.cwd);

  await supervisor.settling.settle.settleTask("b2c3d4e5", "discard", undefined, "captain");
  const told = () => tasks.timeline("b2c3d4e5").filter((event) => event.data?.kept === true);
  await vi.waitFor(() => expect(told()).toHaveLength(1), GIT_WAIT);

  expect(await copyWhole(copy.cwd)).toEqual(before);
  expect(tasks.get("b2c3d4e5")).toMatchObject({ status: "dropped", workspaceState: "present" });
  expect(told()).toMatchObject([
    {
      feed: true,
      text: "working copy kept - a program is using it, so nothing in it was deleted; the app tries again each time it opens",
    },
  ]);
  expect(inbox.allOfKind("closed-copy-stays").map((wake) => wake.facts.why)).toEqual(["in-use"]);

  // Still in use at the next start: named there, and not told a second time.
  await start();
  expect(await copyWhole(copy.cwd)).toEqual(before);
  expect(said()).toContain(
    '1 working copy is in use, so nothing in it was deleted: "Correct the meter". The app tries again the next time it starts.',
  );
  expect(told()).toHaveLength(1);

  await free();
  await start();
  expect(existsSync(copy.cwd)).toBe(false);
  expect(tasks.get("b2c3d4e5")?.workspaceState).toBe("removed");
});
