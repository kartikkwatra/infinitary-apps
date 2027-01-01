import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { expect, it } from "vitest";
import {
  crewInSandbox,
  type SandboxPick,
  saysSandboxLacks,
} from "../../../tests/helpers/cloudCrew";
import { endTurn, fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { sandboxCardId } from "./sandboxLacks";

// Formal verification (bounded check), intent: the approved plan for leaving a cloud sandbox.
// Rules: 1. "A task whose sandbox was named never runs elsewhere without the captain's yes", and one
// whose sandbox Automatic picked leaves by itself only once its crewmate said what is missing, unless
// the captain kept it there. 2. "The sandbox is deleted only after they arrived": its work is brought
// home, the record says the task left, and only then is the sandbox deleted.
// Bound: every order of up to 4 of the steps below on one task, for each of the four ways a sandbox is
// chosen, through the real supervisor, records and card. The oracle is what the test pressed or said.
// Not reached: two steps at one moment, a restart between two steps, and the bytes themselves
// (src/core/environments/cloudTask.integration.test.ts cuts the move off at each reach of the provider).

fakeCrewTimersEachTest();

const TASK = "panel";

async function world(pick: SandboxPick) {
  const h = await crewInSandbox(TASK, pick);
  /** What was said and pressed; `yes` is the captain's own word for the move that now waits. */
  return { ...h, said: { lacks: false, yes: false, kept: false } };
}
type World = Awaited<ReturnType<typeof world>>;
const moveOf = (w: World) => w.tasks.get(TASK)?.shape?.computer_move;
const card = (w: World) => w.cards().find(({ id }) => id === sandboxCardId(TASK));

const presses = (action: "move" | "stay") => (w: World) => {
  if (!card(w)) return false;
  if (action === "move") w.said.yes = true;
  w.supervisor.cardActions.act(sandboxCardId(TASK), action);
};
/** Each step answers false when it changed nothing: what follows was then checked without it. */
const STEPS: Record<string, (w: World) => unknown> = {
  "the crewmate says what is missing": async (w) => {
    if (!w.crewmate.isStreaming()) return false;
    await saysSandboxLacks(w, "macOS with Xcode");
    w.said.lacks = true;
  },
  "the turn ends": (w) => (w.crewmate.isStreaming() ? endTurn(w.crewmate, TASK) : false),
  "Move is pressed": presses("move"),
  "Keep is pressed": presses("stay"),
  "the captain asks for the move": async (w) => {
    if (moveOf(w)) return false;
    w.said.yes = true;
    await w.supervisor.moves.requestComputerMove(TASK, RUNS_ON_THIS_MAC, "captain");
  },
  "the captain cancels the move": async (w) => {
    if (!moveOf(w)) return false;
    await w.supervisor.moves.cancelComputerMove(TASK, "captain");
    // Taking back their own ask says nothing about what the crewmate lacks.
    if (!w.said.yes) w.said.kept = true;
    w.said.yes = false;
  },
  "its work can come home no more, or again": (w) => {
    w.stuck.why = w.stuck.why ? undefined : "boat.dev did not answer";
  },
};
const LENGTH = 4;
const LEAVING = [`${TASK} brought`, `${TASK} left`, `${TASK} deleted`];

/** A move under way goes to its end, or waits for the turn. */
async function settle(w: World): Promise<void> {
  await tick();
  for (let turn = 0; turn < 500; turn++) {
    const move = moveOf(w);
    if (!move || (move.phase === "waiting" && w.crewmate.isStreaming())) {
      // Words sent to the crewmate open its conversation from real files: this waits for that open.
      await w.supervisor.sessions.resumeTask(TASK, "lane-resume");
      await tick();
      return;
    }
    await new Promise(setImmediate);
    await tick();
  }
  throw new Error("the task never came to rest");
}

it.each(["task", "parent", "project", "automatic"] as const)(
  "leaves a sandbox its %s chose only as the captain and the pick allow, and deletes it last, in any order",
  { timeout: 300_000 },
  async (pick) => {
    const seen = { orders: 0, left: 0, stayed: 0, asked: 0 };
    const queue = Object.keys(STEPS).map((step) => [step]);
    for (let order = queue.pop(); order; order = queue.pop()) {
      const w = await world(pick);
      const about = order.join(", ");
      let still = false;
      for (const step of order) {
        still = (await STEPS[step]?.(w)) === false;
        await settle(w);
        const allowed = w.said.yes || (pick === "automatic" && w.said.lacks && !w.said.kept);
        const left = w.left.length > 0;
        if (left) expect(allowed, about).toBe(true);
        expect(w.left, about).toEqual(left ? LEAVING : []);
        expect(w.tasks.get(TASK)?.runsIn ?? null, about).toBe(left ? null : CLOUD);
        // A move that could not bring the work home is over, and a later one asks again.
        if (!left && !moveOf(w)) w.said.yes = w.said.lacks = false;
        if (card(w)) seen.asked++;
        if (left) {
          expect(card(w), about).toBeUndefined();
          still = true;
          break;
        }
      }
      if (!still && order.length < LENGTH)
        for (const step of Object.keys(STEPS)) queue.push([...order, step]);
      seen.orders++;
      seen[w.left.length ? "left" : "stayed"]++;
      await w.supervisor.disposeAll();
      w.db.close();
      await freeSpentMemory();
    }
    // The orders reach tasks that leave, that stay, and whose card asks.
    expect(seen.left).toBeGreaterThan(15);
    expect(seen.stayed).toBeGreaterThan(50);
    expect(seen.asked).toBeGreaterThan(15);
  },
);
