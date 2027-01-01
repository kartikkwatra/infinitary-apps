import { describe, expect, it } from "vitest";
import { namedLinesText } from "./namedList";
import { DROP_REVIEW_STALE, dropQuestionOf, dropRefusalOf } from "./recordDrop";
import type { DropEffects } from "./tasks";

const effects: DropEffects = {
  parts: [
    { key: "FI3-13", title: "Sound the channel", started: false },
    { key: "FI3-14", title: "Mark the reef", started: true },
  ],
  waiting: [{ key: "FI3-20", title: "Light the buoys" }],
  underway: [
    { key: "FI3-21", title: "Count the buoys" },
    { key: "FI3-22", title: "Ring the bell" },
  ],
};
const none: DropEffects = { parts: [], waiting: [], underway: [] };

describe("Drop task's first press on the record", () => {
  it("refuses never-started work whose record lists no effects", () => {
    expect(dropRefusalOf("drop-task", null)).toBe(DROP_REVIEW_STALE);
    expect(dropRefusalOf("drop-task", undefined)).toBe(DROP_REVIEW_STALE);
  });

  it("asks when the record lists the effects, even when they are empty", () => {
    expect(dropRefusalOf("drop-task", effects)).toBeNull();
    expect(dropRefusalOf("drop-task", none)).toBeNull();
  });

  it("never refuses stopping started work, which reviews no effects", () => {
    expect(dropRefusalOf("stop-task", null)).toBeNull();
  });
});

describe("Drop task's question on the record", () => {
  it("names what happens to the parts, the waiting tasks and the working ones, in that order", () => {
    expect(namedLinesText(dropQuestionOf("FI3-12", "drop-task", effects))).toBe(
      "Drop FI3-12? It won't start, and there is no unfinished work to keep. Its record stays." +
        " Its part FI3-13 stays planned. Its part FI3-14 has started and keeps working." +
        " FI3-20 is still waiting on this work. Dropping this task will not start it." +
        " 2 tasks are already working (FI3-21 and FI3-22) and will not be stopped.",
    );
  });

  it("asks with the lead alone when nothing else is affected", () => {
    expect(namedLinesText(dropQuestionOf("FI3-12", "drop-task", none))).toBe(
      "Drop FI3-12? It won't start, and there is no unfinished work to keep. Its record stays.",
    );
  });

  it("names each card still asking right after the lead, on work started or not", () => {
    // An outside report: a dropped task took down a card still holding the action asked for.
    const cards = [{ title: "Make the charts public?" }, { title: "Which harbour first?" }];
    const named =
      ' Its card "Make the charts public?" still waits for your answer and goes away with it.' +
      ' Its card "Which harbour first?" still waits for your answer and goes away with it.';
    expect(namedLinesText(dropQuestionOf("FI3-12", "stop-task", effects, cards))).toBe(
      `Drop FI3-12? It ends the task and keeps a copy of its unfinished work.${named}`,
    );
    const waiting = { parts: [], waiting: effects.waiting, underway: [] };
    expect(namedLinesText(dropQuestionOf("FI3-12", "drop-task", waiting, cards))).toBe(
      `Drop FI3-12? It won't start, and there is no unfinished work to keep. Its record stays.${named}` +
        " FI3-20 is still waiting on this work. Dropping this task will not start it.",
    );
  });

  it("says a copy of unfinished work is kept on started work, and names no effects there", () => {
    expect(namedLinesText(dropQuestionOf("FI3-12", "stop-task", effects))).toBe(
      "Drop FI3-12? It ends the task and keeps a copy of its unfinished work.",
    );
  });

  // The ask: a long list shows a few names and a count, never one run of text (docs/named-lists.md).
  it("names three of a long list and counts the rest, with every task and its title as rows", () => {
    const waiting = [13, 14, 15, 16, 17].map((at) => ({ key: `FI3-${at}`, title: `Buoy ${at}` }));
    const cards = ["One?", "Two?", "Three?", "Four?"].map((title) => ({ title }));
    const question = dropQuestionOf("FI3-12", "drop-task", { ...none, waiting }, cards);
    expect(question.slice(1)).toEqual([
      {
        text: "Its 4 cards (One?, Two?, Three? and 1 more) still wait for your answer and go away with it.",
        rows: ["One?", "Two?", "Three?", "Four?"],
      },
      {
        text: "5 tasks are still waiting on this work (FI3-13, FI3-14, FI3-15 and 2 more). Dropping this task will not start them.",
        rows: [
          "FI3-13 Buoy 13",
          "FI3-14 Buoy 14",
          "FI3-15 Buoy 15",
          "FI3-16 Buoy 16",
          "FI3-17 Buoy 17",
        ],
      },
    ]);
  });
});
