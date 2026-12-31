import { describe, expect, it, vi } from "vitest";
import { computerMoveHome, MINI, REAL_GIT_WAIT } from "../../../tests/helpers/computerMoveHome";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import type { DependencyInstall } from "../workspace/workspaceService";
import { CONTEXT_CONTINUE_TEXT } from "./crewRenewals";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// INF-14952 part A, the captain: "moving a task should not break continuity of
// anything. it should be almost not perceivable by the user". A landed move's
// crewmate goes on at once, as one after a model switch does.
describe("a moved task's crewmate goes on at once (INF-14952, real git)", {
  timeout: 10_000,
}, () => {
  const { startedHere } = computerMoveHome();

  it("starts one turn there right after its install ends, the restart words first", async () => {
    const installed = deferred<DependencyInstall>();
    const h = await startedHere({ install: () => installed.promise });
    expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.install).toHaveBeenCalled(), REAL_GIT_WAIT);
    expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
    expect(h.boot.promptCalls).toEqual([]);

    installed.resolve({ outcome: "offline", ms: 1200 });
    await vi.waitFor(() => expect(h.boot.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    const words = h.boot.promptCalls[0] ?? "";
    const moved = words.indexOf("your task moved to Kun's Mac mini");
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(words.indexOf(CONTEXT_CONTINUE_TEXT)).toBeGreaterThan(moved);
    await vi.waitFor(
      () => expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined(),
      REAL_GIT_WAIT,
    );
    expect(h.boot.promptCalls).toHaveLength(1);
    expect(h.crewmate.promptCalls).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  it("starts no turn for a task in the backlog, which hears the move with the words sent to it", async () => {
    const h = await startedHere();
    expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
    expect(h.tasks.starts.setQueued(h.taskId, "unqueue-task", { actor: "captain" }).ok).toBe(true);
    h.crewmate.finishPrompt();
    await vi.waitFor(() => {
      expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
      expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined();
    }, REAL_GIT_WAIT);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.boot.promptCalls).toEqual([]);

    await h.supervisor.steer.steerCrewmate(h.taskId, "Check the footer too.");
    await vi.waitFor(() => expect(h.boot.promptCalls).toHaveLength(1), REAL_GIT_WAIT);
    expect(h.boot.promptCalls[0]).toContain("your task moved to Kun's Mac mini");
    expect(h.boot.promptCalls[0]).toContain("Check the footer too.");
    expect(h.boot.promptCalls[0]).not.toContain(CONTEXT_CONTINUE_TEXT);
    await h.supervisor.disposeAll();
  });

  it("starts no turn while its lane is held when its install ends", async () => {
    const installed = deferred<DependencyInstall>();
    const h = await startedHere({ install: () => installed.promise });
    expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.install).toHaveBeenCalled(), REAL_GIT_WAIT);
    h.reach.mini = false;
    installed.resolve({ outcome: "offline", ms: 1200 });
    await vi.waitFor(
      () => expect(h.tasks.get(h.taskId)?.shape?.computer_move?.preparing).toBeUndefined(),
      REAL_GIT_WAIT,
    );
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.supervisor.facts.laneHeld(h.taskId)).toBe(true);
    expect(h.boot.promptCalls).toEqual([]);
    await h.supervisor.disposeAll();
  });

  it("starts no turn on a lane held after the app stopped under its turn", async () => {
    // A computer move does not answer that hold (docs/inbox.md, "A turn the
    // app stops under twice").
    const installed = deferred<DependencyInstall>();
    const h = await startedHere({ install: () => installed.promise });
    expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
    h.crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.install).toHaveBeenCalled(), REAL_GIT_WAIT);
    h.inbox.holds.holdStuck(h.taskId, 2);
    expect(h.inbox.holds.stuck(h.taskId)?.crashes).toBe(2);
    installed.resolve({ outcome: "offline", ms: 1200 });
    await vi.waitFor(
      () => expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined(),
      REAL_GIT_WAIT,
    );
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.boot.promptCalls).toEqual([]);
    expect(h.inbox.holds.stuck(h.taskId)?.crashes).toBe(2);
    await h.supervisor.disposeAll();
  });
});
