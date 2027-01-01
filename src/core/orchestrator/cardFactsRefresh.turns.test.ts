/**
 * INF-23491 (freezes on alpha 0.8.24-alpha.302): the minute's refresh of
 * every open card held the main thread in one stretch, over 50 ms once some
 * 65 cards were open. It runs over turns now, and what the captain or a
 * crewmate does between two turns must count as it did around one stretch.
 */
import { SETTLE_FACTS_OPEN } from "@shared/cards";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setup as cardSetup } from "../../../tests/helpers/cardServiceHarness";
import { fakeCrewmate, SETTLE_MERGE, setup } from "../../../tests/helpers/crewHarness";
import type { StepRunner } from "../freeze/passSteps";
import { seedTask } from "../tasks/seedTask";
import type { MergeBehind } from "./settleCardFacts";

const TASKS = ["meter", "footer", "header"] as const;
const strip = (words: string) => `${SETTLE_FACTS_OPEN}<span>${words}</span></div>`;
const completion = (task: string, body = `<p>The ${task} is fixed.</p>`) => ({
  id: `${task}-fix`,
  title: `The ${task} is fixed`,
  body,
  actions: [{ id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE }],
});

beforeEach(() => {
  // Each reading of this clock is past the slice, so every card ends its turn.
  let at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (at += 10));
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Three tasks' merge cards on the stack, and a pass that runs `between` after its first turn. */
function stack(host: Parameters<ReturnType<typeof cardSetup>["make"]>[2] = {}) {
  let minute = 1;
  const { tasks, cardStore, make } = cardSetup();
  const cards = make((taskId) => strip(`${taskId} at minute ${minute}`), undefined, host);
  const show = (task: string, body?: string) => {
    const id = cards.emitCrewmateCard(task, completion(task, body), `Fix the ${task}`, "model");
    cards.closeOut({ kind: "crewmate", taskId: task }, "report");
    return id;
  };
  for (const task of TASKS) seedTask(tasks, { id: task, title: `Fix the ${task}`, status: "idle" });
  const [meter, footer, header] = TASKS.map((task) => show(task)) as [string, string, string];
  const minutePass = async (between: () => void) => {
    minute += 1;
    let turns = 0;
    await cards.refreshSettleFactsInTurns((run) => {
      const done = run();
      turns += 1;
      if (turns === 1) between();
      return done;
    });
    return turns;
  };
  return { tasks, cards, cardStore, show, minutePass, meter, footer, header };
}

it("leaves a card closed between turns closed, and refreshes one changed or added there as it now stands", async () => {
  const at = stack();
  seedTask(at.tasks, { id: "dial", title: "Fix the dial", status: "idle" });
  let dial = "";
  await at.minutePass(() => {
    expect(at.cards.get(at.meter)?.body).toContain("meter at minute 2");
    expect(at.cards.get(at.header)?.body).toContain("header at minute 1");
    at.cards.close(at.footer, { kind: "crewmate", taskId: "footer" }, "superseded");
    at.show("header", "<p>The header is fixed at night too.</p>");
    dial = at.show("dial");
  });
  expect(at.cards.get(at.footer)).toBeUndefined();
  expect(at.cardStore.listOpen().map((card) => card.id)).toEqual([at.meter, at.header, dial]);
  for (const read of [at.cards.get(at.header), at.cardStore.get(at.header)]) {
    expect(read?.body).toContain("The header is fixed at night too.");
    expect(read?.body).toContain("header at minute 2");
  }
  expect(at.cards.get(dial)?.body).toContain("dial at minute 2");
});

it("hands on a card behind its change once per reading, never an older one after a newer", async () => {
  const told: (string | undefined)[] = [];
  let behind: MergeBehind | undefined;
  const at = stack({
    mergeBehind: (card) => (card.taskId === "meter" ? behind : undefined),
    mergeFellBehind: (_id, reading) => told.push(reading.current),
  });
  behind = { why: "pushed", shown: "version-1", current: "version-2" };
  await at.minutePass(() => {
    behind = { why: "pushed", shown: "version-1", current: "version-3" };
    at.cards.refreshSettleFacts(["meter"]);
  });
  await at.minutePass(() => {});
  expect(told).toEqual(["version-2", "version-3"]);
});

/** A crew with three cards up, whose minute look records its steps and runs `after` at each one's end. */
function watched(after: (steps: string[]) => void = () => {}) {
  const steps: string[] = [];
  const step: StepRunner = (name, run) => {
    const done = run();
    if (name === "settle-facts" || name === "held-recheck") {
      steps.push(name);
      after(steps);
    }
    return done;
  };
  const h = setup(fakeCrewmate(), { step });
  for (const task of TASKS) {
    seedTask(h.tasks, { id: task, title: `Fix the ${task}`, status: "idle" });
    h.supervisor.cards.emitCrewmateCard(task, completion(task), `Fix the ${task}`, "model");
  }
  steps.length = 0;
  return { h, steps };
}

it("rechecks the held cards only after the last turn, before the minute's look ends", async () => {
  const { h, steps } = watched();
  await h.supervisor.watch.pollCheckWatches(Date.now());
  const turns = steps.slice(0, -1);
  expect(turns.length).toBeGreaterThanOrEqual(TASKS.length);
  expect(new Set(turns)).toEqual(new Set(["settle-facts"]));
  expect(steps.at(-1)).toBe("held-recheck");
  await h.supervisor.disposeAll();
});

it("reads nothing more once the app quits between turns", async () => {
  const quit = { app: () => {} };
  const { h, steps } = watched(() => quit.app());
  const read = vi.spyOn(h.tasks, "get");
  quit.app = () => {
    quit.app = () => {};
    void h.supervisor.disposeAll();
    read.mockClear();
  };
  await h.supervisor.watch.pollCheckWatches(Date.now());
  expect(read).not.toHaveBeenCalled();
  expect(steps).not.toContain("held-recheck");
});
