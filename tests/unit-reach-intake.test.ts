import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the outside
// intake list's test before its groups moved apart still selects the group that reads it.
const root = resolve(import.meta.dirname, "..");
const LIST = "tests/intake-owed-items.test.ts";
const PROPERTIES = "tests/intake-owed-items.property.test.ts";
const RULE_TEXT = "tests/intake-rule-text.test.ts";

describe("the outside intake list's tests", () => {
  it.each([
    ["scripts/intake/owed-items.mjs", [PROPERTIES, LIST]],
    ["scripts/intake/rule-text.mjs", [RULE_TEXT]],
    ["scripts/evals/intakeFixture.ts", [RULE_TEXT]],
    ["docs/outside-intake.md", [LIST, RULE_TEXT]],
    ["tests/helpers/savedReads.ts", [PROPERTIES, LIST]],
    // How the forge command prints an answer, which the list's saved reads hold.
    ["src/core/axi/appToolAnswers.ts", [LIST]],
    ["src/core/axi/appToolRegistry.ts", [LIST]],
    ["src/core/axi/cli.ts", [LIST]],
    ["src/core/axi/protocol.ts", [LIST]],
    ["src/shared/voice.ts", []],
  ])("a change to %s selects the tests that read it", (changed, selected) => {
    expect(directUnitReach([changed], [PROPERTIES, LIST, RULE_TEXT], root)).toEqual(selected);
  });
});
