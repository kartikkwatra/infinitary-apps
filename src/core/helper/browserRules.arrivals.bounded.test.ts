import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { browserRuleValues, NO_POLICY } from "@shared/managedPolicy";
import { expect, it } from "vitest";
import { CROSSINGS, CrossedWire, everyArrival } from "../../../tests/helpers/crossedArrivals";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FakePage } from "../../../tests/helpers/taskBrowserStandIn";
import { PlacedBrowsers } from "../placed/placedBrowsers";
import { ComputerBrowsers } from "./browsers";

// Intent: INF-22134's goal, that browser rules the home answered before a change never replace
// the newer ones on a computer that runs work. The rules, in plain words:
// 1. The home's browser rules in force there never go back to an older set.
// 2. Once everything the home said has arrived, the home's newest set is in force.
//
// Bounded check: every order in which 2 changes and 1 open, or 1 change and 2 opens, can cross
// (`CROSSINGS`), with a browser open there, on the real `ComputerBrowsers` there and the real
// `PlacedBrowsers` at the home.

/** Each set the home holds in turn blocks one site of its own, which names the set in force. */
const SETS = [0, 1, 2].map((version) => ({
  version,
  rules: browserRuleValues({
    ...NO_POLICY,
    browserBlockedUrls: [`set-${version}.example`],
  }),
}));

it("never goes back to older browser rules, whatever order the home's answers and orders arrive in", async () => {
  const dir = scratchDir("infinitary-rules-arrivals-");
  const pages: FakePage[] = [];
  let askRules: () => Promise<unknown> = async () => ({
    installedOnly: false,
    rules: SETS[0]?.rules,
  });
  const computer = await ComputerBrowsers.open({
    host: {
      open: async (input) => {
        const page = new FakePage(input);
        pages.push(page);
        return page;
      },
    },
    spawner: {
      spawn: () => {
        throw new Error("No command runs on this computer here.");
      },
    },
    binDir: join(dir, "bin"),
    version: "9.9.9-test",
    keysDir: join(dir, "task-channel"),
    evidenceDir: (task) => join(dir, task, "evidence"),
    tell: async (channel) =>
      channel === "inf:work:browser-policy"
        ? askRules()
        : channel === "inf:work:private-sites"
          ? { sites: [] }
          : undefined,
    ask: async () => undefined,
    homeChanges: () => ["managed-browser-engine", "home-browser-rules"],
    log: () => undefined,
  });
  /** The one set whose site the open page may not open. */
  const inForce = () => {
    const blocking = SETS.filter(
      ({ version }) =>
        !pages[0]?.opened.allow({ url: `https://set-${version}.example/`, topLevel: true }),
    );
    expect(blocking).toHaveLength(1);
    return blocking[0]?.version as number;
  };
  try {
    await computer.browsers.forTask("t0").navigate({ url: "https://example.com/" });
    let played = 0;
    for (const { changes, asks } of CROSSINGS)
      played += await everyArrival(async () => {
        const wire = new CrossedWire();
        let now = SETS[0] as (typeof SETS)[number];
        let reach: ((contact: { deviceId: string; contact: "in-reach" }) => void) | undefined;
        let crossing = false;
        const home = new PlacedBrowsers({
          devices: {
            ask: (_device, channel, args) =>
              crossing
                ? wire.order(() => computer.answer(channel, args))
                : computer.answer(channel, args),
            onWorkDevice: (listener) => {
              reach = listener as typeof reach;
              return () => {};
            },
            version: () => ({
              contract: PROTOCOL_VERSION,
              takesWork: true,
              changes: ["task-browser-policy"],
            }),
          },
          computers: () => ["work"],
          deviceOf: () => "work",
          nameOf: () => "Work computer",
          installedOnly: () => false,
          browserRules: () => now.rules,
          note: () => {},
          onChange: () => {},
          onReturned: () => {},
          log: () => {},
        });
        const answered = () => ({
          installedOnly: home.installedOnly(),
          rules: home.browserRules(),
        });
        askRules = async () => answered();
        reach?.({ deviceId: "work", contact: "in-reach" });
        await wire.drain();
        expect(inForce()).toBe(0);
        crossing = true;
        askRules = () => wire.ask(answered);
        let newest = 0;
        return {
          wire,
          changes: SETS.slice(1, changes + 1).map((set) => () => {
            now = set;
            home.policyChanged();
          }),
          asks: ["t1", "t2"].slice(0, asks).map((task) => () => {
            // Refused before any browser opens, once the home's keys were asked for.
            void computer.browsers.forTask(task).navigate({ url: "https://192.168.1.1/" });
          }),
          check: (settled) => {
            const version = inForce();
            expect(version).toBeGreaterThanOrEqual(newest);
            newest = version;
            if (settled) expect(version).toBe(changes);
          },
        };
      });
    // An order that ended early would check nothing.
    expect(played).toBeGreaterThan(100);
  } finally {
    computer.closeAll();
  }
}, 20_000);
