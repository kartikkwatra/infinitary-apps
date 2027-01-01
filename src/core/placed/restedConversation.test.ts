import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { gate, placedWorldHooks, stops, world } from "../../../tests/helpers/placedWorld";
import {
  scriptedClaudeCleanup,
  scriptedClaudeWorld,
} from "../../../tests/helpers/scriptedClaudeContract";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { MergeAuthorization } from "../storage/taskRecordTypes";

/**
 * The captain's report (INF-24100): an approved task whose crewmate stopped to
 * wait for its batch, on a computer that runs work, read Working again by
 * itself for 21 minutes, and a message sent meanwhile waited as long. The home
 * had last connected to that computer in the middle of a turn, so its list
 * still named that turn when the conversation opened again.
 *
 * Both computers, their connection, the crew's lanes, the rest and Claude's
 * session are real; only the Claude client is scripted.
 */

// Integration budget (docs/test-cohorts/rested-conversation.md).
vi.setConfig({ testTimeout: 15_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
placedWorldHooks({ now: Date.now, reset: () => vi.restoreAllMocks() });
// The Claude SDK writes this on import, which the shared-worker guard counts as a leak.
const clearSdkWrite = () => {
  delete process.env.NoDefaultCurrentDirectoryInExePath;
};
afterEach(clearSdkWrite);
afterAll(clearSdkWrite);

const TASK = "t-rest";
const HEAD = "a".repeat(40);

/** The captain's merge click, waiting for the batch to take this version. */
const waitingForItsBatch = (): MergeAuthorization => ({
  version: 1,
  id: "auth-1",
  generation: 1,
  issuer: "captain",
  at: Date.now(),
  card: { id: "merge", offerId: "o1", actionId: "merge" },
  target: {
    repoId: "r",
    host: "github.com",
    owner: "o",
    name: "r",
    branch: "inf/x",
    delivery: "direct-pr",
    method: "squash",
  },
  approvedHead: HEAD,
  lineage: [],
  proceedWithOpen: false,
  status: "standing",
  waiting: { on: "queue", head: HEAD, at: Date.now() },
});

/** A task there whose first turn the home connected in the middle of, now ended. */
async function connectedMidTurn() {
  const working = gate();
  const claude = await scriptedClaudeWorld({ beforeToolRecord: () => working.held });
  stops.push(scriptedClaudeCleanup);
  claude.answer({
    tool: "note_progress",
    args: { text: "Fixing the footer." },
    answer: "The footer is fixed.",
  });
  const at = await world(undefined, { claude });
  await at.start(TASK, "Fix the footer.");
  await claude.reached();
  await at.restartHome();
  await at.inReach(TASK);
  const home = at.home();
  const activity = () => home.tasks.get(TASK)?.activity;
  await expect.poll(activity).toBe("running");
  working.open();
  await expect.poll(activity, { timeout: 8_000 }).toBe("idle");
  return {
    home,
    activity,
    /** The conversation is let go while the approval waits for its batch. */
    rest: async () => {
      seedDelivery(home.tasks, TASK, {
        headSha: HEAD,
        mergeAuthorization: waitingForItsBatch(),
      });
      await expect
        .poll(() => home.supervisor.sessions.restBuilder(TASK), { timeout: 8_000 })
        .toBe(true);
    },
    /** A message's turn, from its send to its end. */
    tells: async (words: string) => {
      const asked = claude.served().length;
      await home.supervisor.steer.steerCrewmate(TASK, words, "captain");
      await expect
        .poll(() => claude.served().length, { timeout: 8_000, message: `${words} read` })
        .toBeGreaterThan(asked);
      await expect.poll(activity, { timeout: 8_000 }).toBe("idle");
      expect(home.inbox.allFor(TASK)).toEqual([]);
    },
  };
}

describe("a task there whose crewmate stopped to wait for its batch", () => {
  it("stays idle as its ended client's last event opens the conversation again, and takes a message", async () => {
    const { home, activity, rest, tells } = await connectedMidTurn();
    await tells("Fix the header.");
    // Each batch of that computer's events the home took whole, by what it held.
    const taken: string[][] = [];
    const answer = home.placed.answer.bind(home.placed);
    vi.spyOn(home.placed, "answer").mockImplementation(async (device, channel, request) => {
      const answered = await answer(device, channel, request);
      if (channel === "inf:work:events")
        taken.push(
          (request as { events: { event: { type: string } }[] }).events.map(
            ({ event }) => event.type,
          ),
        );
      return answered;
    });
    const openedAgain = vi.spyOn(home.supervisor, "adoptPlaced");
    await rest();
    await expect.poll(() => taken.flat(), { timeout: 8_000 }).toContain("background_work_changed");
    expect(activity()).toBe("idle");
    expect(openedAgain).toHaveBeenCalledWith(TASK);
    await tells("Fix the header too.");
  });

  it("takes a message at once when no other turn ran since", async () => {
    const { activity, rest, tells } = await connectedMidTurn();
    await rest();
    expect(activity()).toBe("idle");
    await tells("Fix the header too.");
  });
});
