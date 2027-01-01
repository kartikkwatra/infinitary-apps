import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing/queued-starts-reach.md: a split loses no test, so a change that selected the tests of
// a start before queuedStarts.ts moved out of starts.ts still selects them.
const root = resolve(import.meta.dirname, "..");
const FEED = "src/core/orchestrator/crewFacts.test.ts";
const START_TESTS = [
  "src/core/orchestrator/starts.settle.test.ts",
  "src/core/routing/router.test.ts",
  "tests/replay-captain-session.test.ts",
];

describe("the tests a queued start's code selects", () => {
  it.each([
    // The feed's Starting line, which that test reads through the crew harness.
    ["src/core/orchestrator/queuedStarts.ts", [FEED, ...START_TESTS]],
    // Read by the queued half alone since the split.
    ["src/core/orchestrator/namedModel.ts", START_TESTS],
    ["src/core/orchestrator/startWakes.ts", START_TESTS],
    ["src/shared/placement.ts", START_TESTS],
    ["src/shared/voice.ts", []],
  ])("a change to %s selects the start tests that reach it", (changed, selected) => {
    expect(directUnitReach([changed], [FEED, ...START_TESTS], root)).toEqual(selected);
  });
});
