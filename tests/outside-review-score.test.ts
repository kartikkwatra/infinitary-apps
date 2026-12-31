/**
 * The scorer part 4 of INF-20364's approved plan runs: "precision, recall, F1 and accuracy for
 * requests, passes and first yeses". The figures are worked out by hand from the ten rows.
 */

import { describe, expect, it } from "vitest";
import type { Outcome } from "../scripts/intake/review/decide";
import {
  type Expected,
  type Got,
  scoreOf,
  scoreReviews,
  table,
} from "../scripts/intake/review/score";

const head = (number: number) => String(number).padStart(40, "a");
type Row = [Expected["kind"], Expected["expected"], boolean | null, Outcome | null, boolean];
const ROWS: Row[] = [
  // Three requests given where a request was right, one of them an answer that a request stands.
  ["first", "request", null, "request", false],
  ["update", "request", null, "request", false],
  ["reply", "request", null, "answer", false],
  // One missed: passed. One missed: left to the crew.
  ["first", "request", false, "pass", true],
  ["first", "request", null, "crew", false],
  // Two right passes, one with the right first yes, and one request where a pass was right.
  ["first", "pass", true, "pass", true],
  ["update", "pass", null, "pass", false],
  ["first", "pass", true, "request", false],
  // A person's case the review rightly left alone, and one it never finished.
  ["first", "neither", false, "crew", false],
  ["first", "neither", false, null, false],
];
const set = ROWS.map(([kind, expected, firstYes], at) => ({
  number: at,
  head: head(at),
  kind,
  expected,
  firstYes,
}));
const decisions: Got[] = ROWS.flatMap(([kind, , , outcome, firstYes], at) =>
  outcome ? [{ number: at, head: head(at), kind, outcome, firstYes }] : [],
);

describe("the score of GitHub's reviews", () => {
  it("counts every version, those left to the crew or never finished included", () => {
    const report = scoreReviews(set, decisions);
    expect(report).toMatchObject({ items: 10, toCrew: 2, unanswered: 1 });
    // Requests: 3 right, 1 wrong, 2 missed, 4 rightly not given.
    expect(report.requests).toEqual({
      counts: { right: 3, wrong: 1, missed: 2, held: 4 },
      precision: 0.75,
      recall: 0.6,
      f1: 6 / 9,
      accuracy: 0.7,
    });
    // Passes: 2 right, 1 wrong, 1 missed, 6 rightly not given.
    expect(report.passes).toEqual({
      counts: { right: 2, wrong: 1, missed: 1, held: 6 },
      precision: 2 / 3,
      recall: 2 / 3,
      f1: 4 / 6,
      accuracy: 0.8,
    });
    // First yeses, over the 5 versions nobody had said yes to: 1 right, 1 wrong, 1 missed, 2 held.
    expect(report.firstYeses).toEqual({
      counts: { right: 1, wrong: 1, missed: 1, held: 2 },
      precision: 0.5,
      recall: 0.5,
      f1: 0.5,
      accuracy: 0.6,
    });
    expect(table("All", report)).toContain(
      "| Requests | 75.0% | 60.0% | 66.7% | 70.0% | 3 | 1 | 2 | 4 |",
    );
  });

  it("scores updates and replies apart from first reviews", () => {
    const again = scoreReviews(set, decisions, ["update", "reply"]);
    expect(again.items).toBe(3);
    expect(again.requests.counts).toEqual({ right: 2, wrong: 0, missed: 0, held: 1 });
    expect(table("Again", again)).toContain("| First yeses | none | none | none | none |");
  });

  it("gives no figure where there is nothing to divide by, and 0 where nothing right was given", () => {
    expect(scoreOf([{ want: true, got: false }])).toMatchObject({
      precision: null,
      recall: 0,
      f1: 0,
      accuracy: 0,
    });
    expect(scoreOf([{ want: false, got: false }])).toMatchObject({
      recall: null,
      f1: null,
      accuracy: 1,
    });
  });

  // The review of this change: a reply reads the first review's version again, and took its place.
  it("scores a first review and a reply on one version each by its own answer", () => {
    const one = { number: 7, head: head(7), firstYes: null };
    const both: Expected[] = [
      { ...one, kind: "first", expected: "request" },
      { ...one, kind: "reply", expected: "pass" },
    ];
    const got: Got[] = [
      { ...one, kind: "first", outcome: "request", firstYes: false },
      { ...one, kind: "reply", outcome: "pass", firstYes: false },
    ];
    expect(scoreReviews(both, got)).toMatchObject({
      items: 2,
      requests: { counts: { right: 1, wrong: 0, missed: 0, held: 1 } },
      passes: { counts: { right: 1, wrong: 0, missed: 0, held: 1 } },
    });
    expect(scoreReviews(both, got.slice(0, 1)).unanswered).toBe(1);
  });

  it("takes no decision about another version, and no set that names one twice", () => {
    const [item] = set;
    const moved = [{ ...decisions[0]!, head: head(99) }];
    expect(scoreReviews([item!], moved)).toMatchObject({
      unanswered: 1,
      requests: { recall: 0 },
    });
    expect(() => scoreReviews([item!, item!], decisions)).toThrow("twice");
  });
});
