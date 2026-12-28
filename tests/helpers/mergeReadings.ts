import type { DecisionAnswer, DecisionQuestion } from "@shared/decisions";
import { nativeServing } from "../../src/core/decisions/decisionModel";
import type { MergeWords } from "../../src/core/decisions/mergeWords";

/**
 * A merge offer asks the merge question and, one request each per direction
 * with no kept reading, which risk radar reading that direction names and what
 * its words say about merging (`readMergeQuestion`, `MergeReadings`). This
 * answers them as directions that permit merging, or say `words` about it, and
 * name no risk reading, so a stand-in written for the merge question alone
 * keeps its meaning; it returns undefined for the merge question's own request.
 */
export function readingsNone(
  questions: Record<string, DecisionQuestion>,
  words?: MergeWords,
): Record<string, DecisionAnswer> | undefined {
  if (Object.hasOwn(questions, "merge")) return undefined;
  const said = wordsRead(questions, words);
  if (said) return said;
  const serving = nativeServing(questions, "reading-stand-in");
  return Object.fromEntries(
    Object.keys(questions).map((id) => [
      id,
      { value: "none", outcome: "answered" as const, version: serving.versions[id] ?? "" },
    ]),
  );
}

/** The answer to a request asking what a direction's words say about merging; undefined for any other. */
export function wordsRead(
  questions: Record<string, DecisionQuestion>,
  words: MergeWords | "failed" | "abstained" = "permits",
): Record<string, DecisionAnswer> | undefined {
  if (!Object.hasOwn(questions, "words")) return undefined;
  const version = nativeServing(questions, "words-stand-in").versions.words ?? "";
  return {
    words:
      words === "failed" || words === "abstained"
        ? { value: "unsure", outcome: words, version }
        : { value: words, outcome: "answered", version },
  };
}

/** How many of a stand-in's calls asked the merge question itself. */
export function mergeAsks(decide: {
  mock: { calls: [unknown, unknown, Record<string, DecisionQuestion>, ...unknown[]][] };
}): number {
  return decide.mock.calls.filter(([, , questions]) => Object.hasOwn(questions, "merge")).length;
}
