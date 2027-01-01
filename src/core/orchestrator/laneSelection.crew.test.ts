/**
 * A message reaches an idle task however many notices wait on its lane
 * (outside issue #2559, reproduced as INF-18403): a delivery read only the 50
 * oldest rows, so 50 notices, which start no turn, hid every later row for
 * good. The notices are the app's own, told the way each change tells them:
 * overrides, one per different words, which no fold may join. Each case
 * drives a real CrewSupervisor through the crew harness.
 */
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { idleLadderHarness, minutes, settle } from "../../../tests/helpers/idleLadderHarness";
import { IDLE_NUDGE_TEXT } from "./idleWakes";
import { oneDelivery } from "./laneSelection";
import { isStandingNotice } from "./standingNotices";
import { guidanceMarkOf, withGuidanceMark } from "./wakes";

type Harness = Pick<ReturnType<typeof setup>, "supervisor" | "tasks" | "inbox">;

const WORDS = "Rebase onto the new base and report.";
/** The most rows one delivery takes (docs/inbox.md). */
const LIMIT = 50;

/** `count` overrides told to the task, each with words of its own. */
function overrides(h: Harness, taskId: string, count: number): void {
  for (let at = 0; at < count; at += 1)
    h.supervisor.overrides.overrideNoticed(taskId, {
      words: `Merge change ${at} once it is green.`,
      holds: ["asks-first"],
      until: "version",
      at,
    });
}

/** The captain moves the task's care between two levels `count` times. */
function careEdits(h: Harness, taskId: string, count: number): void {
  for (let at = 0; at < count; at += 1) {
    const before = h.tasks.policiesOf(h.tasks.get(taskId));
    const edits = { rigor: at % 2 === 0 ? ("quick" as const) : ("standard" as const) };
    h.tasks.updateFields(taskId, { policies: edits }, "captain");
    h.supervisor.policiesChanged(taskId, edits, before);
  }
}

fakeCrewTimersEachTest();

async function idleTask() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Count presses",
    intent: intentOf("make the meter count every press"),
  });
  await tick();
  await endTurn(crewmate, taskId, "Done with step one.");
  await tick();
  const sweep = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await tick();
  };
  return { ...h, crewmate, taskId, sweep, before: crewmate.promptCalls.length };
}

describe("a row that may start a turn, behind notices", () => {
  for (const count of [LIMIT, 120]) {
    it(`a message in the Crewmate tab starts one turn with its words behind ${count} notices`, async () => {
      const h = await idleTask();
      overrides(h, h.taskId, count);
      expect(h.inbox.allFor(h.taskId)).toHaveLength(count);
      await h.supervisor.steer.steerFromCrewmateTab(h.taskId, WORDS);
      await tick();
      const turns = h.crewmate.promptCalls.slice(h.before);
      expect(turns).toHaveLength(1);
      expect(String(turns[0])).toContain(WORDS);
      // As many notices as fit beside it, the oldest first; the rest wait for a later turn.
      expect(String(turns[0])).toContain("Merge change 48 once it is green.");
      expect(String(turns[0])).not.toContain("Merge change 49 once it is green.");
      await endTurn(h.crewmate, h.taskId, "Rebased.");
      await h.sweep();
      expect(h.crewmate.promptCalls).toHaveLength(h.before + 1);
      expect(h.inbox.allFor(h.taskId)).toHaveLength(count - 49);
    });

    it(`a background job's end starts a turn behind ${count} notices`, async () => {
      const h = await idleTask();
      overrides(h, h.taskId, count);
      h.supervisor.watch.deliverJobEnd({
        jobId: "j7",
        ownerId: h.taskId,
        startedAt: Date.now() - 6_000,
        command: "pnpm test meter",
        exitCode: 0,
        durationMs: 6_000,
        tail: "all passed",
      });
      await h.sweep();
      const turns = h.crewmate.promptCalls.slice(h.before);
      expect(turns).toHaveLength(1);
      expect(String(turns[0])).toContain("pnpm test meter");
    });

    it(`${count} notices alone start no turn`, async () => {
      const h = await idleTask();
      overrides(h, h.taskId, count);
      for (let at = 0; at < 5; at += 1) await h.sweep();
      expect(h.crewmate.promptCalls).toHaveLength(h.before);
      expect(h.inbox.allFor(h.taskId)).toHaveLength(count);
    });
  }

  it("a lane saved with 61 copies of one care notice delivers the message behind them, told once", async () => {
    const h = await idleTask();
    careEdits(h, h.taskId, 1);
    const [notice] = h.inbox.allFor(h.taskId);
    if (notice?.facts?.kind !== "task-policies-changed") throw new Error("No care notice waits");
    // v0.8.21-alpha.247 queued the same notice again at each start.
    for (let start = 0; start < 60; start += 1) h.inbox.enqueue(h.taskId, { facts: notice.facts });
    await h.supervisor.steer.steerFromCrewmateTab(h.taskId, WORDS);
    await h.sweep();
    const turns = h.crewmate.promptCalls.slice(h.before);
    expect(turns).toHaveLength(1);
    expect(String(turns[0])).toContain(WORDS);
    expect(String(turns[0]).split("Current policies for")).toHaveLength(2);
    await endTurn(h.crewmate, h.taskId, "Rebased.");
    expect(h.inbox.allFor(h.taskId)).toEqual([]);
  });
});

describe("the app's own wakes, behind notices", () => {
  const ladder = idleLadderHarness();

  for (const count of [LIMIT, 120]) {
    it(`the ten-minute nudge starts a turn behind ${count} notices`, async () => {
      const h = await ladder.stopped();
      overrides(h, h.taskId, count);
      const before = h.crewmate.promptCalls.length;
      await h.at(minutes(10));
      const turns = h.crewmate.promptCalls.slice(before);
      expect(turns).toHaveLength(1);
      expect(String(turns[0])).toContain(IDLE_NUDGE_TEXT);
    });

    it(`a timed wait's end starts a turn behind ${count} notices`, async () => {
      const crewmate = fakeCrewmate();
      const h = ladder.clockedSetup(crewmate);
      const { taskId } = await h.supervisor.intake.commission({
        title: "Job",
        intent: intentOf("Start"),
      });
      await settle();
      await h.specs[0]?.onReport?.("The suite runs elsewhere.", undefined, {
        checkBack: { minutes: 20, waitingFor: "the suite on the other computer" },
      });
      await endTurn(crewmate, taskId, "The suite runs elsewhere.");
      await settle();
      overrides(h, taskId, count);
      const before = crewmate.promptCalls.length;
      for (let at = 0; at < 25 && crewmate.promptCalls.length === before; at += 1) {
        ladder.clock.now += minutes(1);
        h.supervisor.watch.reconcileIdle(ladder.clock.now);
        await h.supervisor.watch.sweepGates(ladder.clock.now);
        await h.supervisor.watch.sweepInbox(ladder.clock.now);
        await settle();
      }
      expect(String(crewmate.promptCalls[before])).toContain("the suite on the other computer");
    });
  }
});

/**
 * Formal verification (bounded check, from the goal: "however many notices
 * wait in a task's lane, a row that may start a turn is always selected and
 * served").
 * Rule: "An idle task's delivery holds every row that may start a turn, up to
 * the limit and oldest first, then as many notices as fit, oldest first, in the
 * lane's order; and it is empty exactly when no row may start a turn."
 *
 * Every mix of the counts below, on both sides of the limit, in every layout
 * named; one message at every place among 51 notices. The expected rows are
 * worked out from how each lane was laid out.
 */
describe("one delivery from an idle task's lane", () => {
  type Kind = "message" | "notice";
  const LAYOUTS: Record<string, (messages: number, notices: number) => Kind[]> = {
    "notices first": (messages, notices) => [
      ...Array<Kind>(notices).fill("notice"),
      ...Array<Kind>(messages).fill("message"),
    ],
    "messages first": (messages, notices) => [
      ...Array<Kind>(messages).fill("message"),
      ...Array<Kind>(notices).fill("notice"),
    ],
    "one of each in turn": (messages, notices) =>
      Array.from({ length: Math.max(messages, notices) }, (_, at): Kind[] => [
        ...(at < notices ? (["notice"] as const) : []),
        ...(at < messages ? (["message"] as const) : []),
      ]).flat(),
  };

  it("holds each message and then the notices that fit, for every count and place", async () => {
    const h = await idleTask();
    const wrong: string[] = [];
    const check = (name: string, lane: readonly Kind[]) => {
      const rows = lane.map((kind, at) => {
        if (kind === "message") return { kind, id: h.inbox.enqueue(h.taskId, `Message ${at}.`) };
        const id = h.inbox.enqueue(h.taskId, {
          facts: {
            kind: "task-override-changed",
            task: { id: h.taskId, key: "INF-1", title: "Count presses" },
            override: { words: `Merge change ${at}.`, holds: ["asks-first"], until: "task" },
          },
        });
        return { kind, id };
      });
      const messages = rows.filter((row) => row.kind === "message").slice(0, LIMIT);
      const notices = rows.filter((row) => row.kind === "notice").slice(0, LIMIT - messages.length);
      const expected =
        messages.length === 0
          ? []
          : [...messages, ...notices].map((row) => row.id).sort((a, b) => a - b);
      const got = h.supervisor.facts.deliverableRows(h.taskId, Date.now()).map((row) => row.id);
      if (got.join() !== expected.join()) wrong.push(name);
      h.inbox.deleteFor(h.taskId);
    };
    for (const messages of [0, 1, 2, 49, 50, 51])
      for (const notices of [0, 1, 49, 50, 51, 120])
        for (const [layout, lay] of Object.entries(LAYOUTS))
          check(`${messages} messages, ${notices} notices, ${layout}`, lay(messages, notices));
    for (let at = 0; at <= 51; at += 1)
      check(`one message after ${at} of 51 notices`, [
        ...Array<Kind>(at).fill("notice"),
        "message",
        ...Array<Kind>(51 - at).fill("notice"),
      ]);
    expect(wrong).toEqual([]);
  });

  it("keeps guidance marks in their order behind notices", async () => {
    const h = await idleTask();
    overrides(h, h.taskId, 120);
    for (const mark of [2, 3, 1])
      h.inbox.enqueue(h.taskId, withGuidanceMark(`Line ${mark}.`, mark));
    const rows = h.supervisor.facts.deliverableRows(h.taskId, Date.now());
    expect(rows.flatMap((row) => guidanceMarkOf(row.facts) ?? [])).toEqual([1, 2, 3]);
    expect(rows).toHaveLength(LIMIT);
  });

  it("leaves notices behind, never the message, when a computer's link has room for less", async () => {
    const h = await idleTask();
    overrides(h, h.taskId, 5);
    const message = h.inbox.enqueue(h.taskId, WORDS);
    const rows = oneDelivery(h.inbox.allFor(h.taskId), {
      bytes: 100,
      of: (row) => (isStandingNotice(row) ? 30 : 50),
    });
    expect(rows.map((row) => row.id)).toContain(message);
    expect(rows.filter(isStandingNotice)).toHaveLength(1);
  });

  it("leaves notices behind, never the message, when the turn's context fills the prompt", async () => {
    const h = await idleTask();
    overrides(h, h.taskId, 3);
    // A computer's session answers how far a prompt passes its link's frame.
    Object.assign(h.crewmate, {
      promptOverflow: (text: string) => (text.includes("Merge change 1 once") ? 1 : 0),
    });
    await h.supervisor.steer.steerFromCrewmateTab(h.taskId, WORDS);
    await tick();
    const [prompt] = h.crewmate.promptCalls.slice(h.before).map(String);
    expect(prompt).toContain(WORDS);
    expect(prompt).toContain("Merge change 0 once it is green.");
    expect(prompt).not.toContain("Merge change 1 once it is green.");
    expect(h.inbox.allFor(h.taskId)).toHaveLength(2);
  });
});
