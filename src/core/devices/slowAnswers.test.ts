import { expect, it } from "vitest";
import { type AnswerLine, SlowAnswers } from "./slowAnswers";

/**
 * What a line says a request waited on. Intent: INF-23947's approved plan,
 * part window-slow-wait-record: the line names the frame that was arriving,
 * so a slow spell's cause can be read from it afterwards.
 */

function answers() {
  let now = 0;
  const lines: AnswerLine[] = [];
  const slow = new SlowAnswers({
    now: () => now,
    beat: () => {},
    shown: () => true,
    open: () => (line) => lines.push(line as AnswerLine),
  });
  const hear = (frame: object) => {
    const message = Buffer.from(JSON.stringify(frame));
    slow.heard(message, { frameBytes: message.length, part: "whole" });
  };
  return {
    slow,
    lines,
    hear,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

const CARDS = [{ id: "soundings", title: "Soundings", body: "<p>Nine fathoms.</p>".repeat(500) }];

it("marks a long answer as the request's own, and not a list a short answer came behind", () => {
  const { slow, lines, hear, pass } = answers();
  const list = slow.asked("inf:cards:list", 7);
  pass(3_000);
  hear({ t: "result", id: 7, ok: true, value: CARDS });
  list?.ended("answered");
  const click = slow.asked("inf:cards:close", 8);
  hear({ t: "push", seq: 4, channel: "inf:cards", payload: CARDS });
  pass(3_000);
  hear({ t: "result", id: 8, ok: true, value: { ok: true } });
  click?.ended("answered");
  expect(lines[0]?.frame).toMatchObject({ kind: "result", channel: "inf:cards:list", own: true });
  expect(lines[1]?.frame).toMatchObject({ kind: "push", channel: "inf:cards" });
  expect(lines[1]?.frame).not.toHaveProperty("own");
});

it("counts none of the time the main process was held, before or after the request", () => {
  const { slow, lines, pass } = answers();
  const early = slow.asked("inf:cards:close", 1);
  pass(3_000);
  const late = slow.asked("inf:cards:list", 2);
  pass(5_000);
  slow.mainHeld(2_800, 8_000);
  pass(2_100);
  early?.ended("answered");
  late?.ended("answered");
  expect(lines.map(({ channel, ms }) => ({ channel, ms }))).toEqual([
    { channel: "inf:cards:close", ms: 4_900 },
    { channel: "inf:cards:list", ms: 2_100 },
  ]);
});
