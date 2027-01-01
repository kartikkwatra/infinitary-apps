/**
 * A task's move to another Claude account while its client runs background commands (outside
 * request #3600: such a move ended them and said nothing). The app's own move off a spent account
 * waits for them, until something waits for the task; a move that goes ahead names each command it
 * ended on the timeline and tells the conversation it opens, with where the output is. Each case
 * drives a real CrewSupervisor through the crew harness, whose scripted client says how its
 * commands ended while it closes, as Claude's does.
 */
import * as m from "@shared/i18n/messages.generated";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { EffectiveTaskPolicies } from "@shared/taskPolicies";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  type SetupExtras,
  saysStoppedAsItGoes,
  setup,
} from "../../../tests/helpers/crewHarness";
import { settle } from "../../../tests/helpers/idleLadderHarness";
import { INBOX_ATTEMPT_MAX, type InboxStore } from "../storage/inboxStore";
import { CRASH_HOLD_LIMIT } from "../storage/laneHolds";

fakeCrewTimersEachTest();

const SUITE = { id: "bybac1mss", description: "Run the long suite" };
const RAN_OUT = { fromLabel: "alex@example.com" };
const WORDS = "Carry on with the login fix.";
const STOPPED = m.crewmateMoveEndedCommand({ command: SUITE.description });

const ASKERS = {
  app: RAN_OUT,
  captain: undefined,
  disconnect: { ...RAN_OUT, disconnect: true as const },
};

/** One message on the task's lane as each way it can wait there, and whether a move serves it. */
const LANES: Record<
  string,
  {
    serves: boolean;
    fill: (inbox: InboxStore, task: string, policies: EffectiveTaskPolicies) => void;
  }
> = {
  empty: { serves: false, fill: () => {} },
  new: { serves: true, fill: (inbox, task) => void inbox.enqueue(task, WORDS) },
  "held to the reset": {
    serves: true,
    fill: (inbox, task) => {
      const id = inbox.enqueue(task, WORDS);
      inbox.markDelivered([id]);
      inbox.holds.releaseAfterProviderFailure([id], { notBefore: Date.now() + 7_200_000 });
    },
  },
  "out of attempts": {
    serves: true,
    fill: (inbox, task) => {
      const id = inbox.enqueue(task, WORDS);
      inbox.spend(id, INBOX_ATTEMPT_MAX);
    },
  },
  "set aside": {
    serves: false,
    fill: (inbox, task) => inbox.markEscalated(inbox.enqueue(task, WORDS)),
  },
  "held after crashes": {
    serves: false,
    fill: (inbox, task) => {
      const id = inbox.enqueue(task, WORDS);
      for (let ends = 0; ends < CRASH_HOLD_LIMIT; ends += 1) {
        inbox.markDelivered([id]);
        inbox.holds.resetInFlight([], { unexpected: true });
      }
    },
  },
  "a standing notice": {
    serves: false,
    fill: (inbox, task, policies) =>
      void inbox.enqueue(task, {
        facts: {
          kind: "task-policies-changed",
          task: { id: task, key: "", title: "Fix the login timeout" },
          policies,
        },
      }),
  },
};

/** A task idle on the spent account, and the conversation a move opens on the other one. */
async function idleOnSpent(extras: SetupExtras = {}) {
  const opus = { provider: CLAUDE_PROVIDER_ID, id: "claude-opus-5-5" };
  const crewmate = fakeCrewmate({ model: opus });
  const moved = fakeCrewmate({ model: opus });
  const h = setup(crewmate, {
    routedModel: opus,
    crewmates: [moved],
    accounts: {
      selectForSpawn: () => "acct_max",
      reselectForResume: (_taskId, accountId) => ({
        ...(accountId ? { accountId } : {}),
        changed: false,
      }),
      labelOf: (accountId) => (accountId === "acct_pro" ? "alex+pro@example.com" : undefined),
    },
    ...extras,
  });
  const { taskId, started } = await h.supervisor.intake.commission({
    title: "Fix the login timeout",
    intent: intentOf("do something"),
  });
  await started;
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  await endTurn(crewmate, taskId, "The suite runs in the background.");
  const runs = (closing?: Promise<void>) => {
    crewmate.emit({ type: "background_work_changed", count: 1, tasks: [SUITE] });
    saysStoppedAsItGoes(crewmate, [SUITE], closing);
  };
  const lines = () => h.tasks.timeline(taskId).map((event) => event.text);
  return { ...h, taskId, crewmate, moved, runs, lines };
}

describe("a move to another Claude account while the task's client runs a command", () => {
  it("waits when the app moves it by itself, and goes once the command ended", async () => {
    const { supervisor, tasks, taskId, crewmate, runs } = await idleOnSpent();
    runs();

    const waits = await supervisor.moves.switchAccount(taskId, "acct_pro", RAN_OUT);
    expect(waits).toMatchObject({ ok: false, said: { m: "crewmateSwitchRunsCommands" } });
    expect(crewmate.disposed).toBe(false);
    expect(tasks.get(taskId)?.accountId).toBe("acct_max");

    crewmate.emit({ type: "background_work_changed", count: 0, tasks: [] });
    const goes = await supervisor.moves.switchAccount(taskId, "acct_pro", RAN_OUT);
    expect(goes.ok).toBe(true);
    expect(tasks.get(taskId)?.accountId).toBe("acct_pro");
  });

  it("goes ahead for a message that waits, and names what it ended", async () => {
    const { supervisor, tasks, inbox, taskId, moved, runs, lines } = await idleOnSpent();
    runs();
    // Its turn met the spent allowance: held to the reset, hours away.
    const held = inbox.enqueue(taskId, WORDS);
    inbox.markDelivered([held]);
    inbox.holds.releaseAfterProviderFailure([held], { notBefore: Date.now() + 7_200_000 });

    const goes = await supervisor.moves.switchAccount(taskId, "acct_pro", RAN_OUT);

    expect(goes.ok).toBe(true);
    expect(tasks.get(taskId)?.accountId).toBe("acct_pro");
    expect(lines().filter((line) => line === STOPPED)).toHaveLength(1);
    await vi.waitFor(() => expect(moved.promptCalls.join("\n")).toContain(WORDS));
    expect(moved.promptCalls.join("\n")).toContain('"Run the long suite" was stopped');
  });

  it("goes at once on the captain's switch, and the new conversation hears what it ended", async () => {
    const { supervisor, crewmate, taskId, moved, runs, lines } = await idleOnSpent();
    runs();
    const before = crewmate.promptCalls.length;

    expect(await supervisor.moves.switchAccount(taskId, "acct_pro")).toMatchObject({ ok: true });

    await vi.waitFor(() => expect(moved.promptCalls).toHaveLength(1));
    const heard = moved.promptCalls[0];
    expect(heard).toContain(
      "this task's move to another account or model ended the Claude Code process it ran in",
    );
    expect(heard).toContain("/private/tmp/claude-501/tasks/bybac1mss.output");
    await settle();
    expect(crewmate.promptCalls).toHaveLength(before);
    expect(moved.promptCalls).toHaveLength(1);
    expect(lines().filter((line) => line === STOPPED)).toHaveLength(1);
  });

  // Goal of the fix for #3600, part 3: the notice reaches the new conversation. An open that ran
  // ahead of the old client's last word failed the move and opened a conversation without it.
  it.each([
    [
      "a message",
      (h: Awaited<ReturnType<typeof idleOnSpent>>) =>
        h.supervisor.steer.steerCrewmate(h.taskId, WORDS),
    ],
    [
      "the lane's sweep",
      (h: Awaited<ReturnType<typeof idleOnSpent>>) => {
        h.inbox.enqueue(h.taskId, WORDS);
        return h.supervisor.watch.sweepTaskLane(h.taskId, Date.now());
      },
    ],
  ])("opens once when %s comes while the old client closes", async (_, comes) => {
    const h = await idleOnSpent();
    const opened = h.sessionSpecs.length;
    let closed = () => {};
    h.runs(new Promise<void>((done) => (closed = done)));

    const going = h.supervisor.moves.switchAccount(h.taskId, "acct_pro");
    await vi.waitFor(() => expect(h.crewmate.dispose).toHaveBeenCalled());
    const came = comes(h);
    await settle();
    expect(h.sessionSpecs).toHaveLength(opened);

    closed();
    expect(await going).toMatchObject({ ok: true });
    await came;
    await vi.waitFor(() => expect(h.moved.promptCalls.length).toBeGreaterThan(0));
    expect(h.sessionSpecs).toHaveLength(opened + 1);
    expect(h.moved.promptCalls[0]).toContain('"Run the long suite" was stopped');
    await endTurn(h.moved, h.taskId, "Read it.");
    await settle();
    const heard = [...h.moved.promptCalls, ...h.moved.steers.map(({ text }) => text)].join("\n");
    expect(heard.split(WORDS)).toHaveLength(2);
  });

  it("leaves a job's end that comes as the move begins to the conversation it opens", async () => {
    const { supervisor, crewmate, taskId, moved } = await idleOnSpent();
    const before = crewmate.promptCalls.length;
    const going = supervisor.moves.switchAccount(taskId, "acct_pro", RAN_OUT);
    supervisor.watch.deliverJobEnd({
      jobId: "30d411a0",
      ownerId: taskId,
      command: "pnpm test",
      exitCode: 0,
      durationMs: 4_000,
      tail: "passed",
    });
    expect(await going).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(moved.promptCalls.join("\n")).toContain('"pnpm test" exited 0'));
    expect(crewmate.promptCalls).toHaveLength(before);
  });

  // Rule: the app's own move off a spent account waits exactly while a command or job of the task
  // runs and nothing a turn would serve waits for it; a move someone asked for never waits.
  it("waits by that rule for every work, lane and asker", async () => {
    const wrong: string[] = [];
    let cases = 0;
    for (const command of [false, true])
      for (const job of [false, true])
        for (const [lane, { serves, fill }] of Object.entries(LANES))
          for (const [asker, ranOut] of Object.entries(ASKERS)) {
            const h = await idleOnSpent({ hasRunningJobs: () => job });
            if (command) h.runs();
            const record = h.tasks.get(h.taskId);
            const policies = record && h.tasks.policiesOf(record);
            if (!policies) throw new Error("The task has no policies.");
            fill(h.inbox, h.taskId, policies);
            const { ok } = await h.supervisor.moves.switchAccount(h.taskId, "acct_pro", ranOut);
            const waits = asker === "app" && (command || job) && !serves;
            cases += 1;
            if (ok === waits)
              wrong.push(
                `command ${command}, job ${job}, lane ${lane}, asker ${asker}: moved ${ok}`,
              );
            await h.supervisor.disposeAll();
          }
    expect(wrong).toEqual([]);
    expect(cases).toBe(2 * 2 * 7 * 3);
  }, 60_000);
});
