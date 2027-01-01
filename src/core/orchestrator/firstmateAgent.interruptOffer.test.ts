import type { FirstmateTurnView } from "@shared/firstmateTurn";
import { expect, it, vi } from "vitest";
import { fakeClockEachTest, setup, tick } from "../../../tests/helpers/firstmateHarness";

fakeClockEachTest();

/*
 * What the windows are told of the turn they can interrupt. The captain's ask:
 * "i feel we should give user an explicit control to interrupt first mate's
 * turn so it can unstuck", and the plan they approved: the button shows at once
 * on their own message, after 30 seconds on anything else and then until the
 * turn ends; the quiet line shows from 3 minutes; the card at 20 minutes gains
 * the same button.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function app() {
  const told: (FirstmateTurnView | null)[] = [];
  const f = setup({ now: () => Date.now(), turnTold: (turn) => told.push(turn) });
  return {
    ...f,
    told,
    finish: async () => {
      f.session.emitTurnEnd("Noted.");
      f.session.resolveNextPrompt();
      await tick();
      await tick();
    },
  };
}

it("offers the interrupt at once on the captain's message, and takes it back as the turn ends", async () => {
  const f = app();
  await f.agent.converse("look into the gauge");
  await tick();
  const turn = f.told.at(-1);
  expect(turn).toEqual({ id: f.agent.stop.interruptible()?.id, offered: true });
  await f.finish();
  expect(f.told.at(-1)).toBeNull();
});

it("offers it on any other turn only after 30 seconds, then until that turn ends", async () => {
  const f = app();
  f.agent.notifyOp(
    { facts: { kind: "scheduled", prompt: "check the harbor release", catchUp: false } },
    "scheduled",
  );
  await tick();
  const began = f.told.at(-1);
  expect(began?.offered).toBe(false);
  await vi.advanceTimersByTimeAsync(28 * SECOND);
  expect(f.told.at(-1)?.offered).toBe(false);
  await vi.advanceTimersByTimeAsync(3 * SECOND);
  expect(f.told.at(-1)).toEqual({ id: began?.id, offered: true });
  f.session.emitDelta("still here");
  await tick();
  expect(f.told.at(-1)?.offered).toBe(true);
  await f.finish();
  expect(f.told.at(-1)).toBeNull();
});

it("says how long the first mate has been quiet from 3 minutes, until its next sign of life", async () => {
  const f = app();
  await f.agent.converse("long think");
  await tick();
  const start = Date.now();
  f.agent.checkQuiet(start + 3 * MINUTE - 10 * SECOND);
  expect(f.told.at(-1)?.quietMinutes).toBeUndefined();
  f.agent.checkQuiet(start + 3 * MINUTE);
  expect(f.told.at(-1)?.quietMinutes).toBe(3);
  f.agent.checkQuiet(start + 5 * MINUTE + 10 * SECOND);
  expect(f.told.at(-1)?.quietMinutes).toBe(5);
  f.session.emitDelta("still here");
  await tick();
  expect(f.told.at(-1)?.quietMinutes).toBeUndefined();
});

it("ends the quiet turn from the card at 20 minutes, and no turn after it", async () => {
  const f = app();
  await f.agent.converse("long think");
  await tick();
  f.agent.checkQuiet(Date.now() + 21 * MINUTE);
  await tick();
  const card = f.cards().find(({ id }) => id === "card-fm-quiet");
  const [button] = card?.actions ?? [];
  expect(button?.label).toBe("Interrupt");
  expect(card?.body).toContain("Interrupt ends its turn");
  // What the plan's answer "only a press ends a turn that ignores its limit" rules out.
  expect(card?.body).not.toMatch(/restart|by itself|on its own/);

  f.supervisor.cardActions.act("card-fm-quiet", button?.id ?? "no button");
  await tick();
  expect(f.told.at(-1)?.stopping).toBe(true);
  await f.finish();
  expect(f.tasks.capture.lastTurn()?.reply?.interrupted).toBe(true);
  expect(f.cards().find(({ id }) => id === "card-fm-quiet")).toBeUndefined();
});
