import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// GitHub forge's tests and journeys before githubForge.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/forge/providers/github/";
const OWNERS = ["mergeRules.ts", "merges.ts", "projects.ts", "pulls.ts", "teamQueueFiles.ts"];
/** Drive the forge itself, or a caller of what it answers. */
const READERS = [
  "src/core/batches/tip.test.ts",
  "src/core/orchestrator/changeChecks.test.ts",
  `${DIR}batches.test.ts`,
  `${DIR}githubForge.owners.test.ts`,
  `${DIR}githubForge.reviewGate.test.ts`,
  `${DIR}githubForge.test.ts`,
  `${DIR}merge.test.ts`,
].sort();

const specs = readdirSync(resolve(root, "tests/e2e"))
  .filter((file) => file.endsWith(".spec.ts"))
  .map((file) => `tests/e2e/${file}`);
const texts = new Map<string, string | undefined>();
const read = (file: string) => {
  if (!texts.has(file)) {
    const path = resolve(root, file);
    texts.set(file, existsSync(path) ? readFileSync(path, "utf8") : undefined);
  }
  return texts.get(file);
};
const journeys = (file: string) => [
  ...requested(select({ changed: [`${DIR}${file}`], sourceDiff: "", specs, read })).keys(),
];

describe("the GitHub forge's tests", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root)).toEqual(READERS);
  });
});

describe("the GitHub forge's journeys", () => {
  const forge = journeys("githubForge.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    expect(forge).toContain("tests/e2e/gitlab-delivery.spec.ts");
    expect(journeys(owner)).toEqual(expect.arrayContaining(forge));
  });
});
