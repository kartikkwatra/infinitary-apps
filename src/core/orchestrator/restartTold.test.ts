/**
 * Outside request #3666: a hold on publishing given after a task's work began
 * never reached the conversation an update opened, so its branch was pushed.
 * A conversation that replaces a task's earlier one is served, after its
 * brief, the goal as it stands and everything the captain and the first mate
 * said since; and every Start of a parked task says why it was parked, in the
 * same conversation too (docs/delivery-rigor.md, "What a new conversation is
 * told again").
 */
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";

fakeCrewTimersEachTest();

const BEFORE = "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const AFTER = "1a2b3c4d-0000-4000-8000-000000000001";
const OPUS = { provider: CLAUDE_PROVIDER_ID, id: "claude-opus-5-5" };
const GOAL = "Change the meter's export so old readers still open it.";
const HOLD = "Do not push the branch or open a pull request until I have read it.";
const HELD_GOAL = `${GOAL} Keep the branch on this computer until it has been read.`;
const TOLD = "What you were told on this task since its brief";

/** A task whose first turn has ended, and the conversation an update would replace its own with. */
async function startedTask() {
  const claude = (sessionId: string) => ({
    model: OPUS,
    sessionId,
    resume: { backend: "claude" as const, sessionId },
  });
  const first = fakeCrewmate(claude(BEFORE));
  const updated = fakeCrewmate({
    ...claude(AFTER),
    renewal: { from: BEFORE, changed: ["prompt"] },
  });
  const h = setup(first, {
    routedModel: OPUS,
    crewmates: [updated],
    alsoServes: ["claude"],
    bind: async (accountId) => ({ backend: "claude", accountId: accountId ?? "acct_claude" }),
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Keep the meter's file format",
    intent: intentOf(GOAL),
  });
  await tick();
  await endTurn(first, taskId, "The export is written. Reading it over next.");
  return { h, first, updated, taskId };
}

type Started = Awaited<ReturnType<typeof startedTask>>;

/** One turn the message starts, read and ended. */
async function say({ first, taskId }: Started, send: () => Promise<unknown>) {
  const before = first.promptCalls.length;
  await send();
  await tick();
  expect(first.promptCalls.length, "the message reached the open conversation").toBe(before + 1);
  await endTurn(first, taskId, "Noted.");
}

function park({ h, taskId }: Started, reason: string) {
  expect(
    h.supervisor.hostOps.moveToBacklog(
      taskId,
      { actor: "firstmate", via: "tool", decision: null },
      reason,
    ),
  ).toMatchObject({ ok: true });
}

const heardBy = (crewmate: FakeCrewmate): string =>
  [...crewmate.promptCalls, ...crewmate.steers.map((steer) => steer.text)].join("\n");

const HOLDS: { given: string; words: string; give: (started: Started) => Promise<void> }[] = [
  {
    given: "typed in the Crewmate tab",
    words: HOLD,
    give: async (started) => {
      await say(started, () =>
        started.h.supervisor.steer.steerFromCrewmateTab(started.taskId, HOLD),
      );
      park(started, "The meter work comes first.");
    },
  },
  {
    given: "written as the reason for its move to the backlog",
    words: HOLD,
    give: async (started) => park(started, HOLD),
  },
  {
    given: "written into its goal by an edit",
    words: HELD_GOAL,
    give: async (started) => {
      started.h.tasks.updateFields(started.taskId, { goal: HELD_GOAL }, "firstmate");
      park(started, "The meter work comes first.");
    },
  },
];

describe("#3666: a hold on publishing reaches the conversation a Start runs in", () => {
  for (const hold of HOLDS)
    for (const update of [false, true])
      it(`${hold.given}, ${update ? "across an update" : "with no update"}`, async () => {
        const started = await startedTask();
        const { h, first, updated, taskId } = started;
        await hold.give(started);
        await tick();
        if (update) expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
        await h.supervisor.starts.startQueuedNow(taskId);
        await tick();
        const runsIn = update ? updated : first;
        expect(runsIn.promptCalls.at(-1)).toContain("This task left the backlog");
        expect(heardBy(runsIn)).toContain(hold.words);
      });
});

/**
 * The rule, checked over every order of up to three of these events on the
 * real supervisor: whatever a task was told reaches the first turn of the
 * conversation that replaces its earlier one, once, in the order it was said,
 * whole or named as cut; and the message that opens it is not told twice.
 */
type Event = "tab" | "long tab" | "mate" | "long mate" | "park" | "goal";
const EVENTS: Event[] = ["tab", "long tab", "mate", "long mate", "park", "goal"];
/** Two of these pass the budget (`TOLD_WHOLE_MAX`), one does not. */
const LONG = 25_000;

function orders(length: number): Event[][] {
  if (length === 0) return [[]];
  return orders(length - 1).flatMap((rest) => EVENTS.map((event) => [...rest, event]));
}

async function firstTurnAfter(events: Event[]) {
  const started = await startedTask();
  const { h, updated, taskId } = started;
  const said: { opening: string; ending: string; length: number }[] = [];
  let goal = GOAL;
  for (const [at, event] of events.entries()) {
    const opening = `Told${at}: keep the branch here.`;
    const ending = `End${at}.`;
    const words = event.startsWith("long")
      ? `${opening} ${"x".repeat(LONG)} ${ending}`
      : `${opening} ${ending}`;
    if (event === "goal") {
      goal = `${GOAL} Edit${at}.`;
      h.tasks.updateFields(taskId, { goal }, "firstmate");
      continue;
    }
    said.push({ opening, ending, length: words.length });
    if (event === "park") {
      park(started, words);
      await say(started, () => h.supervisor.starts.startQueuedNow(taskId));
    } else if (event.endsWith("tab"))
      await say(started, () => h.supervisor.steer.steerFromCrewmateTab(taskId, words));
    else await say(started, () => h.supervisor.steer.steerCrewmate(taskId, words));
  }
  expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
  await h.supervisor.steer.steerCrewmate(taskId, "Carry on now.");
  await tick();
  return { text: updated.promptCalls[0] ?? "", said, goal };
}

const count = (text: string, part: string): number => text.split(part).length - 1;

describe("#3666: what a replacing conversation is told, over every order of up to three events", () => {
  for (const length of [0, 1, 2, 3])
    it(`${length} ${length === 1 ? "event" : "events"}`, { timeout: 60_000 }, async () => {
      for (const events of orders(length)) {
        const { text, said, goal } = await firstTurnAfter(events);
        const label = events.join(", ");
        expect(text, label).toContain(`Goal: ${goal}\n`);
        expect(count(text, "Carry on now."), label).toBe(1);
        const toldAt = text.indexOf(TOLD);
        expect(toldAt > -1, label).toBe(said.length > 0);
        let last = toldAt;
        for (const { opening, ending, length: characters } of said) {
          expect(count(text, opening), `${label}: ${opening}`).toBe(1);
          const at = text.indexOf(opening);
          expect(at, `${label}: ${opening} in order`).toBeGreaterThan(last);
          last = at;
          if (!text.includes(ending))
            expect(text.slice(at), `${label}: ${opening} named as cut`).toMatch(
              new RegExp(`^[^\\n]*\\(cut: ${characters} characters, at \\d+\\)`),
            );
        }
        // The newest of the captain's own words is never what is cut.
        const newestTab = events.findLastIndex((event) => event.endsWith("tab"));
        if (newestTab > -1) expect(text, label).toContain(`End${newestTab}.`);
      }
    });
});
