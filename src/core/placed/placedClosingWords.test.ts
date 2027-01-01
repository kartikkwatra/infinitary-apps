import { describe, expect, it, vi } from "vitest";
import {
  api,
  gate,
  model,
  placedWorldHooks,
  savedPlaceAtHome,
  world,
} from "../../../tests/helpers/placedWorld";
import { PlacedTasks } from "../helper/placedTasks";

// Intent: a crewmate's turn on another computer that ends while the home is away, once the
// home kept its place past that turn's start, still gives its closing words to the task's
// record as the turn's report, which the first mate reads, once the home is back. Real home,
// computer, connection and Pi over the stub model (`placedWorld.ts`).

// Integration budget (docs/test-cohorts/closing-words-at-the-end.md): two computers and a
// restart of the home.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: Date.now, reset: () => vi.restoreAllMocks() });

const TASK = "t-closing";

type World = Awaited<ReturnType<typeof world>>;

const there = (at: World) => new PlacedTasks(at.dataDir).state(TASK);

const outcome = (at: World) => at.home().tasks.get(TASK)?.outcome;

const reportsHeard = (at: World, words: string) =>
  at
    .home()
    .tasks.eventsOfKinds(TASK, ["report"])
    .filter((event) => event.text === words).length;

describe("a turn there that ends while the home is away, past a place the home kept in it", () => {
  it("records its closing words as the turn's report, once", async () => {
    const at = await world();
    const closing = gate();
    model([
      { text: "Made the footer blue." },
      { tools: [{ name: "note_progress", args: { text: "Reading the header." } }] },
      { held: closing.held, text: "Made the header blue." },
      { text: "Made the title blue." },
    ]);
    await at.start(TASK);
    await expect.poll(() => outcome(at)).toBe("Made the footer blue.");
    await expect.poll(() => at.home().tasks.get(TASK)?.activity).toBe("idle");

    await at.home().supervisor.steer.steerCrewmate(TASK, "Make the header blue.");
    await expect.poll(() => api.openRequests()).toBe(1);
    // The home's kept place is past this turn's start, so a restart here forgets the turn.
    const { kept } = await savedPlaceAtHome(at.home(), at.deviceId, TASK);
    await expect.poll(() => there(at).kept).toBe(kept);

    await at.restartHome(async () => {
      closing.open();
      await expect.poll(() => there(at).running).toBeUndefined();
    });
    await at.inReach(TASK);

    await expect.poll(() => outcome(at)).toBe("Made the header blue.");
    await expect.poll(() => at.home().tasks.get(TASK)?.activity).toBe("idle");
    expect(reportsHeard(at, "Made the header blue.")).toBe(1);

    await at.home().supervisor.steer.steerCrewmate(TASK, "Make the title blue.");
    await expect.poll(() => outcome(at)).toBe("Made the title blue.");
    expect(reportsHeard(at, "Made the header blue.")).toBe(1);
  });
});
