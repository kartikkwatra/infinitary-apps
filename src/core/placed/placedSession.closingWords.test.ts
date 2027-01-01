/**
 * A turn there that the home first knows at its end, because it kept its
 * place past that turn's start and then restarted: its closing words come
 * after the start the end makes for it, so the crew reads them as that
 * turn's report rather than losing them to the start's reset.
 */

import { describe, expect, it } from "vitest";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import type { SessionEvent } from "../session/session";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

const link: PlacedSessionLink = {
  task: "t-1",
  backend: "pi",
  recordDir: "/tmp/t-1",
  callbacks: undefined,
  order: async () => ({ turn: 1 }) as never,
  inReach: () => true,
  takesIdleLetGo: () => true,
  takesFirstSteer: () => false,
  takesBackgroundCommands: () => false,
  copy: async () => {},
  interrupted: () => "The other computer quit before this turn finished.",
  unheard: () => "The other computer no longer runs this turn.",
  released: () => {},
};

function restarted() {
  const placed = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, {
    sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
    backend: "pi",
    controlProfile: CLAUDE_CONTROL_PROFILE,
    streaming: false,
  });
  const events: SessionEvent[] = [];
  placed.subscribe((event) => events.push(event));
  return { placed, events };
}

const kinds = (events: SessionEvent[]) => events.map((event) => event.type);

describe("closing words of a turn first known at its end", () => {
  it("are said after the start its end makes, then the turn ends", async () => {
    const { placed, events } = restarted();
    await placed.take({ type: "turn_closed", text: "Made the header blue." });
    expect(events).toEqual([]);
    await placed.take({
      type: "turn_ended",
      turn: 2,
      outcome: "done",
      orderId: "rows:2:a",
      undelivered: [],
    });
    expect(kinds(events)).toEqual(["continuation_started", "turn_closed", "continuation_ended"]);
    expect(events[1]).toEqual({ type: "turn_closed", text: "Made the header blue." });
  });

  it("are not carried to a later turn when the end starts none", async () => {
    const { placed, events } = restarted();
    await placed.take({ type: "turn_closed", text: "Cut short." });
    await placed.take({
      type: "turn_ended",
      turn: 2,
      outcome: "interrupted",
      orderId: "rows:2:a",
      undelivered: [],
    });
    await placed.take({ type: "turn_started", turn: 3, orderId: "rows:3:b" });
    expect(events.filter((event) => event.type === "turn_closed")).toEqual([]);
  });

  it("go straight through while a turn is followed", async () => {
    const { placed, events } = restarted();
    await placed.take({ type: "turn_started", turn: 2, orderId: "rows:2:a" });
    await placed.take({ type: "turn_closed", text: "Made the header blue." });
    expect(kinds(events)).toEqual(["continuation_started", "turn_closed"]);
  });
});
