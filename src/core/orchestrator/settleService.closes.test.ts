/**
 * Guardrails for the settle service before it splits along its owners
 * (INF-2625's plan, the settle piece): how a task closes. The order a close
 * takes - the crewmate stops, the record and its approval close in one
 * transaction, then the working copy - and
 * the rechecks the first mate's close as done makes after reading the
 * delivery.
 */
import { describe, expect, it, vi } from "vitest";
import {
  HEAD,
  PR,
  type SettleWorld,
  settleWorld,
  standingApproval,
  TASK,
} from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";

function approved(): SettleWorld {
  const world = settleWorld();
  seedDelivery(world.tasks, TASK, { mergeAuthorization: standingApproval() });
  return world;
}

describe("the order a close takes", () => {
  it("spends the approval as the merge answers, then stops the crewmate and closes the record before the working copy goes", async () => {
    const world = approved();
    world.merge = async () => ({
      ok: true,
      text: `Merged #${PR} on GitHub.`,
      receipt: { head: HEAD },
    });
    await world.settle.reportCardSettle(TASK, "merge-pr");
    expect(world.log).toEqual([
      "merge: active/standing",
      "stop runtime: active/consumed",
      "runtime stopped: active/consumed",
      "retire worktree: done/consumed",
    ]);
    expect(world.tasks.get(TASK)?.delivery?.mergeAuthorization).toMatchObject({
      status: "consumed",
      generation: 1,
      receipt: { head: HEAD, at: 1_000 },
    });
  });

  it("revokes a standing approval in the close's own transaction when the task closes any other way", async () => {
    const world = approved();
    await world.settle.reportCardSettle(TASK, "discard");
    expect(world.tasks.get(TASK)).toMatchObject({ status: "dropped", closedReason: "discarded" });
    expect(world.tasks.get(TASK)?.delivery?.mergeAuthorization).toMatchObject({
      status: "revoked",
      reason: "the task closed discarded",
      generation: 2,
    });
    expect(world.log).toEqual([
      "close pull request: active/standing",
      "stop runtime: active/standing",
      "runtime stopped: active/standing",
      "retire worktree: dropped/revoked",
    ]);
  });

  it("records the close before the crewmate stops when the first mate closes finished work", async () => {
    const world = settleWorld();
    seedDelivery(world.tasks, TASK, { prNumber: undefined, headSha: undefined });
    world.live.pull = undefined;
    world.live.deliverable = "operation";
    const answer = await world.done.close(TASK, {
      why: "finished",
      evidence: "The meter reads on time.",
    });
    expect(answer.text).toContain("as finished.");
    expect(world.log.slice(0, 2)).toEqual([
      "stop runtime: active/none",
      "runtime stopped: done/none",
    ]);
  });

  it("closes a cancelled turn's task with the first mate's sentence, its pull request and cards going", async () => {
    const world = settleWorld();
    world.cards.put({
      id: "card-question",
      taskId: TASK,
      author: "crewmate",
      priority: 1,
      title: "Which meter reads first?",
      meta: TASK,
      body: "<p>Which meter reads first?</p>",
      actions: [{ id: "left", label: "The left one", default: true }],
      status: "ready",
      createdAt: 1_000,
    });
    world.closing.expectClosingSentence(TASK, "The captain stopped the meter work.");
    // The cancelled turn already ended: no runtime holds the task.
    world.live.runtime = undefined;
    world.closing.closeRecord(TASK, "cancelled", undefined, "firstmate");
    await world.closing.finishWorkspaceRetirement(TASK);
    expect(world.tasks.get(TASK)).toMatchObject({ status: "dropped", closedReason: "cancelled" });
    expect(
      world.tasks.timeline(TASK).find((event) => event.data?.reason === "cancelled")?.data,
    ).toMatchObject({ closingSentence: "The captain stopped the meter work." });
    expect(world.cards.get("card-question")).toBeUndefined();
    expect(world.log).toContain("close pull request: dropped/none");
    expect(world.log).toContain("retire worktree: dropped/none");
  });

  it.each([
    ["failed", "host"],
    ["cancelled", "captain"],
  ] as const)(
    "revokes a standing approval and takes every approval out of line when a %s turn closes the task",
    async (status, actor) => {
      const removed: string[] = [];
      const world = settleWorld({
        removeQueuedApproval: async (_task, removal) => {
          removed.push(removal.head);
        },
      });
      const otherHead = "b".repeat(40);
      const other = standingApproval({ id: "approval-2", approvedHead: otherHead });
      other.target = { ...other.target, prNumber: PR + 1 };
      seedDelivery(world.tasks, TASK, {
        mergeAuthorization: standingApproval({ queued: [other] }),
      });
      world.live.runtime = undefined;
      world.closing.closeRecord(TASK, status, undefined, actor);
      await world.approvals.queueMarksSettled(TASK);
      const approval = world.tasks.get(TASK)?.delivery?.mergeAuthorization;
      expect(world.tasks.get(TASK)).toMatchObject({ status: "dropped", closedReason: status });
      expect(approval).toMatchObject({
        status: "revoked",
        reason: `the task closed ${status}`,
        generation: 2,
      });
      expect(approval?.queued).toBeUndefined();
      expect(removed).toEqual([HEAD, otherHead]);
    },
  );

  // Intent (docs/task-record.md, "After the close answers"): the one who asked
  // for a close goes on once it is recorded, however long the copy takes to go.
  it.each<[string, (world: SettleWorld) => Promise<{ ok: boolean; text: string }>, string]>([
    [
      "the captain's merge",
      (world) => world.settle.reportCardSettle(TASK, "merge-pr"),
      `Merged #${PR} on GitHub.`,
    ],
    [
      "the first mate's own merge",
      (world) => {
        world.live.autonomy = true;
        return world.settle.settleTaskDetailed(TASK, "merge-pr");
      },
      `Merged #${PR} on GitHub.`,
    ],
    [
      "the first mate's drop",
      (world) => world.settle.settleTaskDetailed(TASK, "discard"),
      "Discarded.",
    ],
    [
      "a close as done",
      (world) => {
        world.live.pull = undefined;
        return world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
      },
      "Shipped in 1.4.",
    ],
  ])(
    "answers %s while the working copy is still being saved and removed",
    async (_way, close, words) => {
      const world = settleWorld();
      let gone = (): void => {};
      world.retireCopy = () =>
        new Promise((resolve) => {
          gone = () => resolve({ outcome: "removed", kept: null });
        });
      const answer = await close(world);
      expect(answer).toMatchObject({ ok: true });
      expect(answer.text).toContain(words);
      await vi.waitFor(() => expect(world.closing.puttingAway(TASK)).toBe(true));
      expect(world.tasks.get(TASK)).toMatchObject({ workspaceState: "present" });
      gone();
      await world.closing.workspaceRetired(TASK);
      expect(world.tasks.get(TASK)).toMatchObject({ workspaceState: "removed" });
    },
  );

  it("keeps a typed failure's facts on a failed turn's close", () => {
    const world = settleWorld();
    const cutOff = { class: "no_headroom" as const, resetsAt: 5_000 };
    world.closing.closeRecord(TASK, "failed", "The plan's allowance ran out.", "host", { cutOff });
    const close = world.tasks.timeline(TASK).find((event) => event.data?.reason === "failed");
    expect(world.tasks.get(TASK)).toMatchObject({ status: "dropped", closedReason: "failed" });
    expect(close?.data).toMatchObject({ failureSignals: "typed", cutOff });
  });

  it("retires a delivery child with its builder, silently", async () => {
    const world = settleWorld();
    seedTask(world.tasks, {
      id: "meter-review",
      title: "Review the meter change",
      parentId: TASK,
      status: "idle",
      shape: { kind: "review", kind_source: "host:review" },
    });
    await world.closing.closeTask(TASK, {
      status: "dropped",
      reason: "discarded",
      actor: "captain",
    });
    expect(world.tasks.get("meter-review")).toMatchObject({
      status: "dropped",
      closedReason: "superseded",
    });
  });
});

describe("a release close rechecks after reading its delivery", () => {
  function released(): SettleWorld {
    const world = settleWorld();
    world.live.pull = {
      ...(world.live.pull as NonNullable<SettleWorld["live"]["pull"]>),
      state: "closed",
    };
    return world;
  }

  it("closes released work once nothing changed during the read", async () => {
    const world = released();
    const answer = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(answer.text).toContain("as released.");
    expect(world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "released" });
  });

  it("refuses when the crewmate started again while the working copy was read", async () => {
    const world = released();
    world.readWork = async () => {
      world.tasks.turns.setActivity(TASK, "running");
      return { dirty: false, unlandedCommits: 0 };
    };
    const answer = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(answer.text).toContain("its state changed while its delivery was read; try again.");
    expect(world.tasks.get(TASK)?.status).toBe("active");
  });

  it("refuses with the wait when another task began holding it during the read", async () => {
    const world = released();
    seedTask(world.tasks, { id: "gauge", title: "Mount the gauge", status: "idle" });
    world.readWork = async () => {
      world.tasks.graph.link("gauge", TASK, "blocks", "crewmate", true);
      return { dirty: false, unlandedCommits: 0 };
    };
    const answer = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(answer.refusal).toMatchObject({ tasks: [expect.objectContaining({ id: "gauge" })] });
    expect(world.tasks.get(TASK)?.status).toBe("active");
  });

  it("holds while its own pull request reads open, and records one it cannot read", async () => {
    const world = settleWorld();
    const answer = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(answer.text).toContain(`its own pull request #${PR} is still open`);
    expect(answer.text).toContain("Soft hold proof");
    // A pull request the app cannot read no longer stops the close (INF-3169's plan).
    world.live.pull = undefined;
    const unread = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(unread.text).toContain(`Its own pull request #${PR} could not be read.`);
    expect(world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "released" });
  });

  it("closes over uncommitted edits it saves, naming the release as where the work went", async () => {
    const world = released();
    world.live.work = { dirty: true, unlandedCommits: 0 };
    const answer = await world.done.close(TASK, { why: "released", evidence: "Shipped in 1.4." });
    expect(answer.text).toContain("uncommitted edits, kept.");
    expect(world.log).toContain("retire worktree: done/none");
  });
});

describe("a handed-on answer's close rechecks after reading the working copy", () => {
  function handedOn(): SettleWorld {
    const world = settleWorld();
    seedDelivery(world.tasks, TASK, { prNumber: undefined, headSha: undefined });
    world.live.pull = undefined;
    world.tasks.capture.recordResultHandoff(TASK, { cardId: "card-done", action: "keep" });
    return world;
  }

  it("closes it as answered when its working copy holds nothing unmerged", async () => {
    const world = handedOn();
    const answer = await world.done.close(TASK, { why: "answered" });
    expect(answer).toMatchObject({ ok: true });
    expect(world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "answered" });
  });

  it("refuses when its work changed while the working copy was read", async () => {
    const world = handedOn();
    world.readWork = async () => {
      world.tasks.turns.setActivity(TASK, "running");
      return { dirty: false, unlandedCommits: 0 };
    };
    const answer = await world.done.close(TASK, { why: "answered" });
    expect(answer.text).toContain("its state changed while its delivery was read; try again.");
    expect(world.tasks.get(TASK)?.status).toBe("active");
  });

  it("holds unmerged work the close names nowhere else", async () => {
    const world = handedOn();
    world.live.work = { dirty: false, unlandedCommits: 1 };
    const answer = await world.done.close(TASK, { why: "answered" });
    expect(answer.text).toContain("holds work that is not merged");
    expect(answer.text).toContain("Soft hold proof");
    expect(world.tasks.get(TASK)?.status).toBe("active");
  });
});

describe("a carried-on close's refusals", () => {
  it.each<[string, (world: SettleWorld) => void | Promise<void>, string]>([
    [
      "it is already closed",
      (world) =>
        world.tasks.close(TASK, { status: "dropped", reason: "cancelled", actor: "captain" }),
      "it is already cancelled.",
    ],
    [
      "a part of it is still open",
      (world) => {
        seedTask(world.tasks, {
          id: "meter-part",
          title: "Calibrate the second meter",
          parentId: TASK,
          status: "queued",
        });
      },
      "Calibrate the second meter",
    ],
  ])("refuses when %s", async (_case, change, words) => {
    const world = settleWorld();
    seedTask(world.tasks, { id: "carrier", title: "Carry the meter on", status: "idle" });
    await change(world);
    const answer = await world.done.close(TASK, { why: "carried_on", carriedBy: "carrier" });
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain(words);
  });

  it("refuses while another settle owns the task", async () => {
    const world = settleWorld();
    seedTask(world.tasks, { id: "carrier", title: "Carry the meter on", status: "idle" });
    world.live.autonomy = true;
    let answer: { ok: boolean; text: string } | undefined;
    world.merge = async () => {
      answer = await world.done.close(TASK, { why: "carried_on", carriedBy: "carrier" });
      return { ok: false, text: "Checks are running.", stop: "checks" };
    };
    await world.settle.settleTaskDetailed(TASK, "merge-pr");
    expect(answer?.text).toContain("another settle of it is already in progress.");
  });
});
