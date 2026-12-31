/**
 * Scores GitHub's reviews against a set whose answers people decided (docs/outside-intake.md,
 * "Reviewed on GitHub"): precision, recall, F1 and accuracy for requests, passes and first yeses.
 *
 *   node scripts/intake/review/score.ts --set <file> --decisions <file> [--decisions <file> ...] [--out <file>]
 *     `set` holds `{"items": [{"number", "head", "kind", "expected": "request"|"pass"|"neither", "firstYes": true|false|null}]}`,
 *     and each `decisions` file is a run's own artifact.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Decision, Outcome } from "./decide.ts";
import type { Kind } from "./queue.ts";

/** One reading of a version with its right answer: a reply has the version its request was about read again. `firstYes` is null where the project had already said yes. */
export type Expected = { number: number; head: string; kind: Kind; expected: "request" | "pass" | "neither"; firstYes: boolean | null };
export type Got = Pick<Decision, "number" | "head" | "kind" | "outcome" | "firstYes">;
export type Score = {
  /** Right, wrongly given, wrongly withheld, and rightly withheld. */
  counts: { right: number; wrong: number; missed: number; held: number };
  /** Null where the set or the answers hold none to divide by. */
  precision: number | null;
  recall: number | null;
  f1: number | null;
  accuracy: number | null;
};
export type Report = {
  items: number;
  /** Versions with no decision, or one never finished: each counts as an answer withheld. */
  unanswered: number;
  toCrew: number;
  requests: Score;
  passes: Score;
  firstYeses: Score;
};

const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);

/** The score of one kind of answer over pairs of what was right and what was given. */
export function scoreOf(pairs: readonly { want: boolean; got: boolean }[]): Score {
  const count = (want: boolean, got: boolean) => pairs.filter((pair) => pair.want === want && pair.got === got).length;
  const counts = { right: count(true, true), wrong: count(false, true), missed: count(true, false), held: count(false, false) };
  return {
    counts,
    precision: share(counts.right, counts.right + counts.wrong),
    recall: share(counts.right, counts.right + counts.missed),
    // From the counts, so a set where nothing was given still scores 0 and never divides 0 by 0.
    f1: share(2 * counts.right, 2 * counts.right + counts.wrong + counts.missed),
    accuracy: share(counts.right + counts.held, pairs.length),
  };
}

/** Scores the items of `kinds`; a decision about another version, or another kind of reading of the same one, answers nothing. */
export function scoreReviews(set: readonly Expected[], decisions: readonly Got[], kinds: readonly Kind[] = ["first", "update", "reply"]): Report {
  const key = ({ number, head, kind }: { number: number; head: string; kind: Kind }) => `${number} ${head} ${kind}`;
  const items = set.filter((item) => kinds.includes(item.kind));
  if (new Set(items.map(key)).size !== items.length) throw new Error("the set names one reading twice");
  const byReading = new Map(decisions.map((decision) => [key(decision), decision]));
  const rows = items.map((item) => ({ item, got: byReading.get(key(item)) }));
  const gave = (outcomes: readonly Outcome[], got: Got | undefined) => got !== undefined && outcomes.includes(got.outcome);
  return {
    items: items.length,
    unanswered: rows.filter(({ got }) => got === undefined || got.outcome === "unfinished").length,
    toCrew: rows.filter(({ got }) => gave(["crew"], got)).length,
    // An `answer` says a request stands, which asks its author for it again.
    requests: scoreOf(rows.map(({ item, got }) => ({ want: item.expected === "request", got: gave(["request", "answer"], got) }))),
    passes: scoreOf(rows.map(({ item, got }) => ({ want: item.expected === "pass", got: gave(["pass"], got) }))),
    firstYeses: scoreOf(rows.flatMap(({ item, got }) => (item.firstYes === null ? [] : [{ want: item.firstYes, got: got?.firstYes === true }]))),
  };
}

const percent = (value: number | null) => (value === null ? "none" : `${(100 * value).toFixed(1)}%`);
export function table(title: string, report: Report): string {
  const row = (name: string, { counts, precision, recall, f1, accuracy }: Score) =>
    `| ${name} | ${percent(precision)} | ${percent(recall)} | ${percent(f1)} | ${percent(accuracy)} | ${counts.right} | ${counts.wrong} | ${counts.missed} | ${counts.held} |`;
  return [
    `${title}: ${report.items} versions, ${report.toCrew} left to the crew, ${report.unanswered} unanswered`,
    "",
    "| Answer | Precision | Recall | F1 | Accuracy | Right | Wrong | Missed | Rightly not given |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    row("Requests", report.requests),
    row("Passes", report.passes),
    row("First yeses", report.firstYeses),
  ].join("\n");
}

function main(): void {
  const { values } = parseArgs({ options: { set: { type: "string" }, decisions: { type: "string", multiple: true }, out: { type: "string" } } });
  if (!values.set || !values.decisions) throw new Error("usage: node scripts/intake/review/score.ts --set <file> --decisions <file> [--decisions <file> ...] [--out <file>]");
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const { items } = read(values.set) as { items: Expected[] };
  const decisions = values.decisions.flatMap((file) => (read(file) as { decisions: Got[] }).decisions);
  const reports = { all: scoreReviews(items, decisions), first: scoreReviews(items, decisions, ["first"]), again: scoreReviews(items, decisions, ["update", "reply"]) };
  console.log([table("All", reports.all), table("First reviews", reports.first), table("Updates and replies", reports.again)].join("\n\n"));
  if (values.out) writeFileSync(values.out, `${JSON.stringify(reports, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
