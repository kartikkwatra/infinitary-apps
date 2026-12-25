/**
 * A work computer stuck halfway through stopping keeps its link to the home
 * open while refusing every order with "This computer is stopping.". The
 * captain's move of its task, approved to leave its work behind, goes from
 * the commit this Mac holds instead of waiting silently, and a move asked
 * without that yes says, past its bound, that the computer answers nothing
 * (docs/helper.md, "Moving a task off a computer that is out of reach").
 *
 * Intent: INF-7443's reproduction report - an approved leave-behind move off
 * a connected computer that answers nothing waited for hours with no word,
 * the same contact, after a home restart, and with a turn under way there.
 *
 * A current helper closes its link as soon as it stops. Refuse work orders at
 * the remote receiver to model an older helper without changing the live link.
 */
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import {
  adoptHere,
  api,
  computerAccount,
  gate,
  gitProject,
  MODEL,
  model,
  PROVIDER,
  placedWorldHooks,
  stops,
  world,
} from "../../../tests/helpers/placedWorld";
import { git } from "../workspace/git";

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

let ahead = 0;
const now = () => Date.now() + ahead;
placedWorldHooks({
  now,
  reset: () => {
    ahead = 0;
  },
});

/** A task started on the computer, idle, its branch's commit brought home. */
async function startedThere() {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.from("")), {
    runsHere: true,
    signedInTo: [computerAccount("acct_placed_there", PROVIDER)],
    served: [{ accountId: "acct_placed_there", models: [{ provider: PROVIDER, id: MODEL }] }],
  });
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([{ text: "Started on the footer." }]);
  await at.start("t-stuck", "Make the footer blue.", repo.id);
  const there = at.folders("t-stuck").work;
  await expect.poll(() => home.tasks.get("t-stuck")?.activity).toBe("idle");
  // Its turn's end brought its branch home: the commit a leave-behind move continues from.
  await expect
    .poll(() => home.tasks.get("t-stuck")?.shape?.home_copy?.sha)
    .toBe(await git(there, ["rev-parse", "HEAD"]));
  const held = home.tasks.get("t-stuck")?.shape?.home_copy?.sha ?? "";
  return { at, home, held };
}

async function stuckStopping(options: { restartHome: boolean; turnRunning?: boolean }) {
  const started = await startedThere();
  const { at, held } = started;
  let { home } = started;
  if (options.turnRunning) {
    // A second turn there, its model answer held, so the turn is under way when the stop starts.
    const answer = gate();
    stops.push(() => answer.open());
    model([{ text: "Now the header.", held: answer.held }]);
    const asked = api.requests.length;
    await home.supervisor.steer.steerCrewmate("t-stuck", "Now do the header too.");
    await expect.poll(() => api.requests.length).toBeGreaterThan(asked);
  }

  at.refuseWorkOrders("This computer is stopping.");
  await expect
    .poll(() => home.devices.ask(at.deviceId, "inf:session:roster", []).catch((e) => String(e)))
    .toContain("This computer is stopping.");

  if (options.restartHome) {
    // The home restart drops the link, not the work computer's refusal.
    await at.restartHome();
    home = at.home();
  }
  await expect.poll(() => home.devices.inReach(at.deviceId), { timeout: 10_000 }).toBe(true);
  return { at, home, held };
}

const MINUTES = 60 * 1000;

type Home = Awaited<ReturnType<typeof startedThere>>["home"];

const NOTICE = "Mac mini is connected but does not answer, so the move cannot go on there";

/** The timeline's lines saying the computer does not answer, each with its saved fact. */
const notices = (home: Home) =>
  home.tasks
    .timeline("t-stuck")
    .filter((event) => event.text === NOTICE)
    .map((event) => (event.data as { said?: { m?: string } } | undefined)?.said?.m);

/**
 * One sweep, `by` later. The time between two of the app's sweeps lets the
 * moves the last one started end, so a sweep here waits for them first: a
 * move whose pack failed says so before its cleanup ends, and a sweep before
 * that end passes over it (INF-15020).
 */
async function tick(home: Home, by: number) {
  await Promise.allSettled(home.supervisor.moves.operations());
  ahead += by;
  await home.supervisor.moves.driveComputerMoves();
  await home.supervisor.watch.sweepGates(now());
}

const leaveBehind = (home: Home) =>
  home.supervisor.moves.requestComputerMove("t-stuck", RUNS_ON_THIS_MAC, "captain", [], true);

describe("a leave-behind move off a connected computer that refuses every order", () => {
  for (const [restartHome, turnRunning] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const)
    it(`goes from the commit this Mac holds (${restartHome ? "after a home restart" : "same contact"}${turnRunning ? ", a turn under way" : ""})`, async () => {
      const { home, held } = await stuckStopping({ restartHome, turnRunning });
      const asked = await leaveBehind(home);
      expect(asked.ok).toBe(true);
      // The answer comes before the move lands and says so.
      expect(asked.text).toContain("it has not moved yet");
      expect(asked.text).toContain(`commit ${held.slice(0, 7)}`);
      expect(home.tasks.get("t-stuck")?.shape?.computer_move?.away?.head).toBe(held);
      await tick(home, MINUTES);
      await expect.poll(() => home.tasks.get("t-stuck")?.deviceId ?? null).toBeNull();
      await expect.poll(() => home.tasks.get("t-stuck")?.shape?.computer_move).toBeUndefined();
    });

  it("says past its bound that a move asked without leaving behind cannot go on, then goes on the captain's yes", async () => {
    const { at, home, held } = await stuckStopping({ restartHome: false, turnRunning: true });
    const asked = await home.supervisor.moves.requestComputerMove(
      "t-stuck",
      RUNS_ON_THIS_MAC,
      "captain",
    );
    expect(asked.ok).toBe(true);
    expect(asked.text).toContain("it has not moved yet");
    await tick(home, 5 * MINUTES);
    const early = home.tasks.get("t-stuck");
    expect(early?.shape?.computer_move?.problem).toBeUndefined();
    expect(early?.deviceId).toBe(at.deviceId);

    await tick(home, 15 * MINUTES);
    await expect.poll(() => home.tasks.get("t-stuck")?.shape?.computer_move?.problem).toBe(NOTICE);
    const record = home.tasks.get("t-stuck");
    if (!record) throw new Error("no task");
    const view = home.supervisor.moves.computerMoveFacts(record).computerMove;
    expect(view?.leftBehind).toContain(held.slice(0, 7));
    // The footer never says it keeps working there: the move counts it as out of reach.
    expect(view?.messages).toBeUndefined();
    // Said once, as a fact each language words.
    expect(notices(home)).toEqual(["crewmateMoveSourceSilent"]);

    expect((await leaveBehind(home)).ok).toBe(true);
    await tick(home, MINUTES);
    await expect.poll(() => home.tasks.get("t-stuck")?.deviceId ?? null).toBeNull();
  });

  it("says at once that a move off it cannot pack its work there, once over several sweeps", async () => {
    const { at, home, held } = await stuckStopping({ restartHome: false });
    expect(
      (await home.supervisor.moves.requestComputerMove("t-stuck", RUNS_ON_THIS_MAC, "captain")).ok,
    ).toBe(true);
    await expect.poll(() => home.tasks.get("t-stuck")?.shape?.computer_move?.problem).toBeDefined();
    for (let sweep = 0; sweep < 4; sweep += 1) await tick(home, MINUTES);
    await expect.poll(() => home.tasks.get("t-stuck")?.shape?.computer_move?.problem).toBe(NOTICE);
    await tick(home, MINUTES);
    expect(notices(home)).toEqual(["crewmateMoveSourceSilent"]);
    expect(home.tasks.get("t-stuck")?.deviceId).toBe(at.deviceId);
    const record = home.tasks.get("t-stuck");
    if (!record) throw new Error("no task");
    const view = home.supervisor.moves.computerMoveFacts(record).computerMove;
    expect(view?.leftBehind).toContain(held.slice(0, 7));
    expect(view?.messages).toBeUndefined();
  });
});

describe("a leave-behind move off a connected computer still catching up", () => {
  it("counts it as out of reach only once it has caught up for no answer past 15 minutes", async () => {
    const { at, home, held } = await startedThere();
    // Back in reach after a drop, its roster read goes unanswered, neither answered nor refused.
    const unanswered = gate();
    const ask = home.devices.ask.bind(home.devices);
    const reading = vi
      .spyOn(home.devices, "ask")
      .mockImplementation(async (device, channel, args) => {
        if (channel === "inf:session:roster") await unanswered.held;
        return ask(device, channel, args);
      });
    stops.push(() => {
      unanswered.open();
      reading.mockRestore();
    });
    await home.drop();
    await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);
    await home.listen();
    await expect.poll(() => home.devices.inReach(at.deviceId), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => home.placed.catchingUpSince(at.deviceId, "t-stuck")).toBeDefined();
    const record = () => {
      const now = home.tasks.get("t-stuck");
      if (!now) throw new Error("no task");
      return now;
    };
    ahead += 14 * MINUTES;
    expect(home.supervisor.moves.awayFact(record())).toBeUndefined();

    ahead += 2 * MINUTES;
    expect(home.supervisor.moves.awayFact(record())).toContain(held.slice(0, 7));
    const asked = await leaveBehind(home);
    expect(asked.ok).toBe(true);
    expect(record().shape?.computer_move?.away?.head).toBe(held);
    await tick(home, MINUTES);
    await expect.poll(() => home.tasks.get("t-stuck")?.deviceId ?? null).toBeNull();
  });
});
