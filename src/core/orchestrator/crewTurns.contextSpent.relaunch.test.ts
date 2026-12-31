/**
 * Outside issue #529: a crewmate stopped at a full conversation, and after
 * the app started again the first mate's `unstick restart`, which its own
 * wake had named, was refused as "not stuck at its provider". The expected
 * behavior: the mark that the conversation is full outlives the relaunch,
 * so the restart and the next wake each open a new conversation and the
 * full one is never prompted again; a refused restart names what does work;
 * and the captain reads that the crewmate stopped and what starts it again.
 * Each case drives a real CrewSupervisor through the crew harness, and a
 * relaunch is `disposeAll` and `reboot` over the same database.
 */
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
} from "../../../tests/helpers/crewHarness";
import { idleLadderHarness, minutes, settle } from "../../../tests/helpers/idleLadderHarness";
import { seatTool } from "../axi/appToolWords";
import type { SessionSpec } from "../session/session";
import type { WorkspaceService } from "../workspace/workspaceService";
import { SUPERVISOR_STEER } from "./crewRuntime";

fakeCrewTimersEachTest();

/** The words a custom connection gave the limit in the report this harness first reproduced. */
const OVERFLOW = "This request exceeds the context window. Shorten it before trying again.";

/** One turn ending as Pi ends it after its own overflow compact-and-retry failed. */
async function overflow(crewmate: FakeCrewmate, taskId: string): Promise<void> {
  crewmate.emit({ type: "turn_failed", taskId, error: OVERFLOW, contextOverflow: true });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await settle();
  await vi.advanceTimersByTimeAsync(80);
}

/** Every turn and steer a conversation was handed. */
const heard = (crewmate: FakeCrewmate) =>
  crewmate.promptCalls.length + crewmate.steer.mock.calls.length;

const FULL = "/tmp/s2.jsonl";

describe("a crewmate whose conversation is full, after the app starts again (#529)", () => {
  const { clock, clockedSetup } = idleLadderHarness();

  /** The limit twice in one run, as the report's crewmate met it: the second conversation is full. */
  async function twiceFull() {
    const first = fakeCrewmate();
    const fresh = fakeCrewmate({ sessionId: "s2", resume: { backend: "pi", sessionFile: FULL } });
    const h = clockedSetup(first, { crewmates: [fresh] });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Read the big logs",
      intent: intentOf("read every log part and report"),
    });
    await vi.waitFor(() => expect(first.promptCalls).toHaveLength(1));
    await overflow(first, taskId);
    await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
    await overflow(fresh, taskId);
    return { ...h, fresh, taskId };
  }

  /**
   * The app quits and starts again over the same record. Its next opens are,
   * in order, `opens`; each spec it was asked for is kept.
   */
  async function relaunch(h: Awaited<ReturnType<typeof twiceFull>>, opens: FakeCrewmate[]) {
    h.supervisor.disposeAll();
    await settle();
    const asked: SessionSpec[] = [];
    const queue = [...opens];
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace as unknown as WorkspaceService },
      vi.fn(async (spec: SessionSpec) => {
        asked.push(spec);
        const next = queue.shift();
        if (!next) throw new Error("no more conversations to open");
        return next;
      }),
      { tasks: h.tasks, now: () => clock.now },
    );
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await settle();
    /** Whether the n-th open after the relaunch asked to reopen the full conversation. */
    const resumed = (n: number) => {
      const shape = asked[n]?.shape;
      return shape?.turns === "rolling" ? shape.record.resume : undefined;
    };
    return { restarted, asked, resumed };
  }

  it("restarts it with unstick restart, never prompting the full conversation", async () => {
    const h = await twiceFull();
    const before = heard(h.fresh);
    const third = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: "/tmp/s3.jsonl" },
    });
    const { restarted, asked, resumed } = await relaunch(h, [third]);

    const answer = await restarted.turns.unstick(h.taskId, "restart");
    expect(answer).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(third.promptCalls).toHaveLength(1));
    expect(asked).toHaveLength(1);
    expect(resumed(0)).toBeUndefined();
    expect(heard(h.fresh)).toBe(before);
    expect(h.tasks.get(h.taskId)?.sessionFile).toBe("/tmp/s3.jsonl");
    restarted.disposeAll();
  });

  it("opens a new conversation for the first mate's steer instead of sending into the full one", async () => {
    const h = await twiceFull();
    const reopened = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: FULL },
    });
    const third = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: "/tmp/s3.jsonl" },
    });
    const { restarted, asked, resumed } = await relaunch(h, [reopened, third]);

    await restarted.steer.steerInternal(h.taskId, "Checks passed.", SUPERVISOR_STEER);
    await settle();
    await vi.waitFor(() => expect(third.promptCalls).toHaveLength(1));
    expect(third.promptCalls[0]).toContain("Checks passed.");
    // Reopened as the full conversation, it is let go untouched.
    expect(resumed(0)).toBeDefined();
    expect(resumed(1)).toBeUndefined();
    expect(heard(reopened)).toBe(0);
    expect(reopened.dispose).toHaveBeenCalled();
    expect(asked).toHaveLength(2);
    restarted.disposeAll();
  });

  it("says on the stall card that it stopped, and its Nudge starts a new conversation after the relaunch", async () => {
    const h = await twiceFull();
    const idleSince = h.tasks.get(h.taskId)?.idleSince ?? clock.now;
    for (const step of [10, 20, 50, 80]) {
      clock.now = idleSince + minutes(step);
      h.supervisor.watch.reconcileIdle(clock.now);
      await settle();
      await vi.advanceTimersByTimeAsync(80);
    }
    const stall = h.supervisor.cards.get(`card-stall-${h.taskId}`);
    expect(stall?.body).toContain(
      "the conversation grew too long for the model, so it stopped - a message or Nudge starts a new one",
    );
    expect(stall?.body).toContain(
      "Nudge starts it again in a new conversation, with its saved work.",
    );
    expect(stall?.body).not.toContain("Nudge tells it to finish");

    const reopened = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: FULL },
    });
    const third = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: "/tmp/s3.jsonl" },
    });
    const { restarted, resumed } = await relaunch(h, [reopened, third]);
    restarted.cardActions.act(`card-stall-${h.taskId}`, "nudge");
    await settle();
    await vi.waitFor(() => expect(third.promptCalls).toHaveLength(1));
    expect(resumed(1)).toBeUndefined();
    expect(heard(reopened)).toBe(0);
    restarted.disposeAll();
  });

  it("refuses unstick restart for a task that is not stuck, naming what reaches it", async () => {
    const crewmate = fakeCrewmate();
    const h = clockedSetup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Read the big logs",
      intent: intentOf("read every log part and report"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await settle();

    const answer = await h.supervisor.turns.unstick(taskId, "restart");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("is not stuck at its provider, so nothing changed.");
    expect(answer.text).toContain(`${seatTool("steer_crewmate")} reaches this one`);
    expect(answer.text).toContain("starts its next turn if it is stopped");
  });
});
