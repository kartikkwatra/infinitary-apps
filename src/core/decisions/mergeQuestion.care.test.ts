import { readFileSync } from "node:fs";
import { rigorSchema } from "@shared/rigor";
import { expect, it } from "vitest";
import { type MergeFacts, mergeState } from "./mergeQuestion";

/**
 * INF-16228's finding, left by the INF-16129 review as care-served-as-internal-name:
 * the captain's direction lets an app-code fix that grows out of a batch repair
 * merge once it "runs at Careful first", and the merge question served such a
 * task's care by its stored name, reviewed, which Opus 5.5 read as not Careful
 * on the study's batch-repair-2 and batch-repair-13. Each care is served by the
 * name the person sees in the English catalog, and the study's Careful case
 * gets the name its direction's words use.
 */
it("serves a task's care by the name the person sees, the one their directions use", () => {
  const study = readFileSync("tests/fixtures/merge/eval.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { id: string; input: MergeFacts });
  const careful = study.find((row) => row.id === "batch-repair-2")?.input;
  if (!careful) throw new Error("The study has no batch-repair-2 case.");
  expect(careful.care).toBe("reviewed");
  const catalog = JSON.parse(readFileSync("src/shared/i18n/messages/en/feed.json", "utf8"));
  const seen = {
    quick: catalog.feedCareQuick,
    standard: catalog.feedCareStandard,
    reviewed: catalog.feedCareReviewed,
  };
  for (const care of rigorSchema.options)
    expect(mergeState({ ...careful, care }, {}, "fence").facts.care).toBe(seen[care]);
  const served = mergeState(careful, {}, "fence").facts.care;
  const direction = careful.directions.find((d) => d.id === "d-merge-list");
  expect(direction?.text).toContain(`runs at ${served} first`);
});
