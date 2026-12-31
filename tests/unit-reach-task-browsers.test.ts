import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { directUnitReach } from "../scripts/unit-reach.ts";
import { selectLinuxReach } from "../scripts/unit-repeats.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the tests
// that start a task browser before taskBrowsers.ts split along its owners still selects them.
const root = resolve(import.meta.dirname, "..");
const AXI = "src/core/axi/crewCommandTool.integration.test.ts";
const LINKED_BROWSERS = [
  "src/core/helper/browsers.starts.integration.test.ts",
  "src/core/helper/browsers.test.ts",
];
const PASSED_ON = "src/core/browser/homeTaskBrowsers.test.ts";
const HANDOFF = "src/core/browser/taskBrowsers.handoff.test.ts";
const LIMIT_WAKE = "src/core/browser/taskBrowsers.limitWake.test.ts";
const READING = "src/core/browser/taskBrowsers.reading.test.ts";
const SIGN_IN_SITES = "src/core/browser/taskBrowsers.signInSites.test.ts";
const STARTS = "src/core/browser/taskBrowsers.starts.test.ts";
const VIEW = "src/core/browser/taskBrowsers.view.test.ts";
const CERTIFICATE = "src/main/host/chrome/chromeEngine.clientCertificate.integration.test.ts";
const CHROME = "src/main/host/chrome/chromeEngine.integration.test.ts";
const PICTURES = "src/main/host/taskBrowserPictures.windows.integration.test.ts";
const POLICY = "src/main/host/taskBrowserPolicy.test.ts";
const READERS = [
  AXI,
  PASSED_ON,
  HANDOFF,
  LIMIT_WAKE,
  READING,
  SIGN_IN_SITES,
  STARTS,
  VIEW,
  ...LINKED_BROWSERS,
  CERTIFICATE,
  CHROME,
  PICTURES,
  POLICY,
];

describe("the tests that start a task browser", () => {
  it.each([
    "browserFacts.ts",
    "captainOpens.ts",
    "endedBrowsers.ts",
    "engineRefusal.ts",
    "googleRefusal.ts",
    "pageWatchers.ts",
    "projectServer.ts",
    "webSignIns.ts",
  ])("stay selected for a change to %s", (file) => {
    const changed = [`src/core/browser/${file}`];
    expect(directUnitReach(changed, READERS, root)).toEqual(READERS);
  });

  it("stay selected for a change to the words that name a computer", () => {
    const readers = [LIMIT_WAKE, READING, SIGN_IN_SITES, STARTS, VIEW, CERTIFICATE, POLICY];
    const changed = ["src/shared/deviceNames.ts"];
    expect(directUnitReach(changed, readers, root)).toEqual(readers);
  });

  it("are left out for a change no task browser reads", () => {
    expect(directUnitReach(["src/shared/voice.ts"], READERS, root)).toEqual([]);
  });

  it("run on the branch check for a change to an owner's import", () => {
    const linux = [HANDOFF, LIMIT_WAKE, READING, STARTS, VIEW];
    expect(selectLinuxReach(["src/core/browser/projectServer.ts"], root).run).toEqual(
      expect.arrayContaining(linux),
    );
  });
});
