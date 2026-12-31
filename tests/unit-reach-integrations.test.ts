import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";
import { selectLinuxReach } from "../scripts/unit-repeats.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// integration service's tests and journeys before service.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/integrations/";
const OWNERS = [
  "callReach.ts",
  "connectionAdds.ts",
  "connectionEdits.ts",
  "connectionEvents.ts",
  "integrationRoster.ts",
];
/** Build the service through the folder's index.ts, too widely imported to select them itself. */
const THROUGH_INDEX = [
  `${DIR}providers/signInEnded.test.ts`,
  `${DIR}service.reader.test.ts`,
  `${DIR}service.test.ts`,
];
/** Import the service itself. */
const DIRECT = [
  `${DIR}panelGrants.bounded.test.ts`,
  `${DIR}panelOffers.bounded.test.ts`,
  `${DIR}reviewedCall.bounded.test.ts`,
  `${DIR}service.accounts.test.ts`,
  `${DIR}service.useOn.test.ts`,
  `${DIR}useOn.bounded.test.ts`,
  "src/core/secrets/give.rule.test.ts",
  "src/core/session/refusalSites.test.ts",
  "src/core/usageReport/auditStream.integration.test.ts",
];
const READERS = [...THROUGH_INDEX, ...DIRECT].sort();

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

describe("the integration service's tests", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root)).toEqual(READERS);
  });

  it.each(["heldWords.ts", "answerWatch.ts"])(
    "stay selected for a change to %s, which its owners import and it does not",
    (module) => {
      expect(directUnitReach([`${DIR}${module}`], DIRECT, root)).toEqual(DIRECT);
    },
  );

  it("run on the branch check for a change to an owner", () => {
    expect(selectLinuxReach([`${DIR}connectionEvents.ts`], root).run).toEqual(
      expect.arrayContaining(READERS),
    );
  });

  it("are left out for a change the service does not read", () => {
    expect(directUnitReach(["src/shared/voice.ts"], READERS, root)).toEqual([]);
  });
});

describe("the integration service's journeys", () => {
  const service = journeys("service.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    expect(service).toContain("tests/e2e/integrations-google.spec.ts");
    expect(journeys(owner)).toEqual(expect.arrayContaining(service));
  });
});
