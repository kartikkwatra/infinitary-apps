import { REPLACED_PUSH_CHANNEL } from "@shared/connection";
import { invokeContract, PUSH_CHANNELS } from "@shared/ipc";
import { expect, it } from "vitest";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { BETWEEN_PARTS, FramePartsReader, partsHeader } from "../connection/frameParts";
import { type AnswerLine, SlowAnswers } from "./slowAnswers";

/**
 * Formal verification, property test. The rules, from INF-23947's approved
 * plan, part window-slow-wait-record: whatever the home sends and whatever is
 * asked, a line holds no word of either beyond the app's own fixed names; and
 * the bytes it says arrived are all that arrived during the wait, and no others.
 * Each case keeps its own count of what it sent, beside the code under test.
 */

const CASES = 400;
const SEED = 23_992;
const SECRETS = [
  "/Users/sam/Projects/harbour",
  "192.0.2.14:47800",
  "Merge the harbour charts",
  'said "channel":"inf:cards"',
  "inf:harbour:charts",
  "é😀 tide",
];
const NAMES = new Set<string>([
  ...PUSH_CHANNELS,
  REPLACED_PUSH_CHANNEL,
  ...Object.keys(invokeContract),
  ...["answer", "answered", "refused", "lost", "other"],
  ...["welcome", "push", "live", "result", "invoke", "unpaired", "control-off"],
]);
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

function wordsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(wordsIn);
}

it("holds only the app's own names, and counts exactly what arrived during the wait", () => {
  const next = seededRandom(SEED);
  const pick = <T>(items: readonly T[]): T => pickFrom(next, items);
  const upTo = (max: number) => Math.floor(next() * max);
  let framesNamed = 0;

  const frame = (): string => {
    const payload = { channel: pick(SECRETS), body: pick(SECRETS).repeat(1 + upTo(40)) };
    return JSON.stringify(
      pick<() => object>([
        () => ({ t: "push", seq: upTo(5_000), channel: pick(PUSH_CHANNELS), payload }),
        () => ({ t: "push", seq: upTo(5_000), channel: pick(SECRETS), payload }),
        () => ({ t: "live", channel: pick([...PUSH_CHANNELS, ...SECRETS]), payload }),
        () => ({ t: "result", id: 1 + upTo(6), ok: true, value: payload }),
        () => ({ t: "result", id: 1 + upTo(6), ok: false, error: pick(SECRETS) }),
        () => ({ t: pick(SECRETS), channel: pick(SECRETS) }),
        () => ({ payload, t: "push" }),
      ])(),
    );
  };

  for (let n = 0; n < CASES; n += 1) {
    let now = 0;
    const lines: AnswerLine[] = [];
    const slow = new SlowAnswers({
      now: () => now,
      beat: () => {},
      shown: () => true,
      open: () => (line) => lines.push(line as AnswerLine),
    });
    const reader = new FramePartsReader((message, of) => slow.heard(message, of));
    let sent = 0;
    const write = (message: Buffer) => {
      sent += message.length;
      reader.read(message);
    };
    const send = () => {
      const bytes = Buffer.from(frame(), "utf8");
      if (next() < 0.4) return write(bytes);
      reader.read(partsHeader(bytes.length));
      for (let at = 0; at < bytes.length; ) {
        if (next() < 0.2) write(Buffer.concat([BETWEEN_PARTS, Buffer.from(frame())]));
        const end = at + 1 + upTo(bytes.length - at);
        write(bytes.subarray(at, end));
        at = end;
      }
    };
    for (let before = upTo(3); before > 0; before -= 1) send();
    const channel = pick([...Object.keys(invokeContract), ...SECRETS]);
    const from = sent;
    const wait = slow.asked(channel, 1 + upTo(6));
    for (let during = upTo(5); during > 0; during -= 1) send();
    now = 2_001 + upTo(80_000);
    if (next() < 0.5) slow.tick();
    wait?.ended(pick(["answered", "refused", "lost"]));

    const last = lines.at(-1);
    expect(last?.bytes).toBe(sent - from);
    expect(last?.ms).toBe(now);
    if (last?.frame?.channel) framesNamed += 1;
    for (const word of lines.flatMap(wordsIn))
      expect(NAMES.has(word) || TIME.test(word), word).toBe(true);
  }
  // Enough cases named a frame's channel for the rule to have been tried on one.
  expect(framesNamed).toBeGreaterThan(CASES / 10);
});
