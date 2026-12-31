import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing/home-move-reach.md: a split loses no test, so a change that selected the cases of the
// Ready list and of an arrive cut short while homeMove.test.ts held them still selects them.
const root = resolve(import.meta.dirname, "..");
const ARRIVE = "src/core/homeMove/arriveOutcome.test.ts";
const MOVE = "src/core/homeMove/homeMove.test.ts";
const READY = "src/core/homeMove/readyList.test.ts";
// Empty for the reason docs/testing/import-only-pins.md gives.
const noReads = ledgerFromReports([], undefined, () => true, unitFiles(root));

describe("the first mate move's tests a change selects", () => {
  it.each([
    // Whether that computer has the program a local server starts, which the Ready list names.
    ["src/core/integrations/providers/mcp/program.ts", READY],
    // The room the Ready list counts, and the git it reads each project with.
    ["src/core/homeMove/space.ts", READY],
    ["src/core/workspace/gitHooksOff.ts", READY],
    // The mark that keeps the old home's first mate stopped while a move is under way.
    ["src/core/homeMove/pendingMove.ts", MOVE],
    // The programs a destination reads as it starts again, for the git a stopped app left copying.
    ["src/core/placed/processResources.ts", ARRIVE],
    ["src/core/placed/macFootprints.ts", ARRIVE],
    ["src/core/platform.ts", ARRIVE],
    ["src/core/platform.ts", READY],
  ])("a change to %s selects %s", (changed, test) => {
    expect(directUnitReach([changed], [test], root, "", noReads)).toEqual([test]);
  });
});
