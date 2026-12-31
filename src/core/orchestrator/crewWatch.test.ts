/**
 * What the crew's watch (`CrewWatch`) does between turns (docs/inbox.md for
 * a job's result on a task's lane; docs/workspace.md for working copies no
 * record explains): a background job's result reaching a crewmate whose
 * conversation was let go, two deliveries that meet at one reopened
 * conversation, and the boot sweep of working copies no task
 * owns, keeping a live task's and saying which ones it could not save
 * first. These cases pin the behaviour no other test reaches. Each drives a
 * public door of the watch and reads what the crewmate heard, what the
 * working copies saw and the feed.
 */

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { ModelSession } from "../session/session";
import { TaskService } from "../tasks/taskService";
import type { TaskWorkspace } from "../workspace/workspaceService";

fakeCrewTimersEachTest();

/** Every order of two up to `most` deliveries that wait for one conversation to reopen, but for sweeps alone. */
function deliveryOrders(most: number): string[] {
  let orders: string[][] = [[]];
  const all: string[] = [];
  for (let length = 1; length <= most; length += 1) {
    orders = orders.flatMap((order) =>
      ["message", "job result", "sweep"].map((kind) => [...order, kind]),
    );
    if (length > 1) all.push(...orders.map((order) => order.join(", ")));
  }
  return all.filter((order) => /message|job/.test(order));
}

describe("the crew's watch between turns, as CrewWatch keeps it", () => {
  it("resumes a crewmate whose conversation was let go to hand it a background job's result", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Count presses",
      intent: intentOf("make the meter count every press"),
    });
    await tick();
    await endTurn(crewmate, taskId, "The tests are running in the background.");
    expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
    const opened = h.sessions.open.mock.calls.length;
    const prompts = crewmate.promptCalls.length;

    h.supervisor.watch.deliverJobResult(
      taskId,
      '[job] background job j1 finished: "pnpm test" exited 0',
    );
    await tick();

    expect(h.sessions.open.mock.calls.length).toBe(opened + 1);
    expect(crewmate.promptCalls).toHaveLength(prompts + 1);
    expect(crewmate.promptCalls.at(-1)).toContain('"pnpm test" exited 0');
    expect(h.events.filter((event) => event.type === "firstmate_note")).toEqual([]);
  });

  // Intent: outside issue #3488. After a restart, two deliveries waited on one reopened
  // conversation, its client refused the second prompt, and that closed the task as failed.
  // Every order of up to three deliveries runs, since which one goes first decides who collides.
  it.each(deliveryOrders(3))(
    "gives a reopened conversation one prompt at a time and every message once: %s",
    async (order) => {
      const h = setup(fakeCrewmate());
      const { taskId } = await h.supervisor.intake.commission({
        title: "Count presses",
        intent: intentOf("make the meter count every press"),
      });
      await tick();
      await h.supervisor.disposeAll();
      h.inbox.ack(h.inbox.allFor(taskId).map((row) => row.id));
      h.inbox.holds.resetInFlight();

      // Refuses a prompt during a turn in the Claude session's own words (`ClaudeRollingSession.prompt`).
      const reopened = fakeCrewmate();
      const prompt = reopened.prompt;
      let refused = 0;
      reopened.prompt = (...args) => {
        if (!reopened.isStreaming()) return prompt(...args);
        refused += 1;
        return Promise.reject(new Error("This session is still working on its current turn."));
      };
      let opened: (session: ModelSession) => void = () => {};
      const open = () =>
        new Promise<ModelSession>((resolve) => {
          opened = resolve;
        });
      const tasks = new TaskService({ db: h.db, repos: h.repos, strict: true });
      const fresh = reboot(h, open, { tasks });
      fresh.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });

      const words: string[] = [];
      const deliveries = order.split(", ").map((kind, at) => {
        if (kind === "sweep") return fresh.watch.sweepTaskLane(taskId, Date.now() + 120_000);
        const text = `Delivery ${at}: check the ${kind}.`;
        words.push(text);
        return kind === "message"
          ? fresh.steer.steerCrewmate(taskId, text, "captain")
          : fresh.watch.deliverJobResult(taskId, text);
      });
      await tick();
      opened(reopened);
      await Promise.all(deliveries);
      await tick();
      while (reopened.isStreaming()) await endTurn(reopened, taskId, "Checked.");

      expect(refused).toBe(0);
      expect(tasks.get(taskId)?.status).toBe("active");
      const heard = [
        ...reopened.promptCalls,
        ...reopened.steer.mock.calls.map(([text]) => text),
      ].join("\n");
      for (const text of words) expect(heard.split(text)).toHaveLength(2);
      await fresh.disposeAll();
    },
  );

  it("keeps a live task's working copy and one whose work could not be saved, and says which at boot", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Count presses",
      intent: intentOf("make the meter count every press"),
    });
    await tick();
    const orphan = (name: string): TaskWorkspace =>
      ({
        taskId: name,
        cwd: join(h.paths.worktreesDir, name),
        branch: `fm/task-${name}`,
        repoDir: h.paths.defaultWorkspaceDir,
      }) as TaskWorkspace;
    h.workspace.listWorktreeDirs = (() => [taskId, "stuck", "saved"]) as never;
    h.workspace.workspaceAt = (async (name: string) => orphan(name)) as never;
    const retired: string[] = [];
    h.workspace.retireTaskWorktree = (async (workspace: TaskWorkspace) => {
      retired.push(workspace.taskId);
      if (workspace.taskId === "stuck") throw new Error("the branch could not be saved");
      return { outcome: "removed" as const, kept: null };
    }) as never;

    await h.supervisor.watch.reconcileFleetHygiene();

    expect(retired).toEqual(["stuck", "saved"]);
    expect(h.events.filter((event) => event.type === "firstmate_note")).toEqual([
      {
        type: "firstmate_note",
        text: "1 working copy with no task is kept because its work could not be saved first: stuck.",
      },
    ]);
  });
});
