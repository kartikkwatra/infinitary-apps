import { describe, expect, it } from "vitest";
import { CROSSINGS, CrossedWire, everyArrival } from "../../../tests/helpers/crossedArrivals";
import { harness } from "../../../tests/helpers/taskBrowserStandIn";
import { PlacedBrowsers } from "../placed/placedBrowsers";

// Intent: the captain's ruling on INF-3129, "a removed site stops loading at once", and
// INF-22134's goal, that an answer the home gave before a change never replaces the newer one.
// The rules, in plain words, for the private sites list on a computer that runs work:
// 1. Once that computer heard any list made after a site was removed, no task browser there
//    reaches the site, unless the captain added it again since.
// 2. Once everything the home said has arrived, its open task browsers reach exactly what the
//    home's newest list covers.
//
// Bounded check: every order in which 2 changes and 1 open, or 1 change and 2 opens, can cross
// (`CROSSINGS`), from each list of two sites through each add or Remove of them, with a browser
// already open there or none, and with 2 changes and 1 open, every point at which the engine can
// finish starting that first browser. It runs the real `TaskBrowsers` there and the real
// `PlacedBrowsers` at the home, which never hears a browser there open during the crossing, as
// when it is slow to.

const SITES = ["wiki.corp.example", "chat.corp.example"] as const;

function toggled(list: readonly string[], site: string): readonly string[] {
  return list.includes(site) ? list.filter((each) => each !== site) : [...list, site];
}

/**
 * Each list the home holds in turn, from every start. The first change is
 * always the first site's: the other half is the same with the names swapped.
 */
function histories(changes: number): (readonly string[])[][] {
  const starts = [[], [SITES[0]], [SITES[1]], [...SITES]];
  const first = starts.map((start) => [start, toggled(start, SITES[0])]);
  if (changes === 1) return first;
  return first.flatMap(([start = [], next = []]) =>
    SITES.map((site) => [start, next, toggled(next, site)]),
  );
}

describe("the private sites list while the home's answers and orders cross", () => {
  it.each([
    ["with a browser open", { open: true, crossings: CROSSINGS }],
    ["with none open yet", { open: false, crossings: CROSSINGS }],
    [
      "with the first one's engine starting meanwhile",
      { open: false, starting: true, crossings: [{ changes: 2, asks: 1 }] },
    ],
  ])("never goes back to an older list, %s", { timeout: 20_000 }, async (_name, from) => {
    const { open, crossings } = from;
    let ask: (task: string) => Promise<readonly string[]>;
    let engine: () => Promise<void>;
    const { browsers, pages, guards } = harness({
      holdOpen: () => engine(),
      privateSites: (task) => ask(task),
      max: 4,
      // The harness's own clock keeps every long wait, and with it each order's pages.
      timer: (ms, fn) => {
        if (ms <= 1_000) queueMicrotask(fn);
        return () => undefined;
      },
    });
    let played = 0;
    for (const { changes, asks } of crossings)
      for (const history of histories(changes))
        played += await everyArrival(async () => {
          for (const task of ["t0", "t1", "t2"]) browsers.closeTask(task);
          pages.length = 0;
          guards.length = 0;
          const listAt = (version: number) => [...(history[version] ?? [])];
          ask = async () => listAt(0);
          engine = async () => {};
          await browsers.forTask("t0").navigate({ url: "https://example.com/" });
          if (!open) browsers.closeTask("t0");
          const wire = new CrossedWire();
          if ("starting" in from) engine = () => wire.there();
          let now = 0;
          let newestHeard = 0;
          const home = new PlacedBrowsers({
            devices: {
              ask: (_device, _channel, args) => {
                const [{ sites }] = args as [{ sites: string[] }];
                const version = now;
                return wire.order(async () => {
                  newestHeard = Math.max(newestHeard, version);
                  browsers.privateSitesChanged(sites);
                });
              },
              onWorkDevice: () => () => {},
              version: () => undefined,
            },
            deviceOf: () => "work",
            nameOf: () => "Work computer",
            privateSites: { list: () => listAt(now) },
            note: () => {},
            onChange: () => {},
            onReturned: () => {},
            log: () => {},
          });
          const fact = browsers.fact("t0");
          if (open && fact) home.heardFact("work", "t0", fact);
          ask = async (task) => {
            const answer = await wire.ask(
              () => ({ version: now, sites: home.privateSiteList(task) }),
              ({ version }) => {
                newestHeard = Math.max(newestHeard, version);
              },
            );
            return answer.sites;
          };
          return {
            wire,
            changes: Array.from({ length: changes }, (_, index) => () => {
              now = index + 1;
              home.privateSitesChanged(listAt(now));
            }),
            asks: Array.from({ length: asks }, (_, index) => () => {
              void browsers.forTask(`t${index + 1}`).navigate({ url: "https://example.com/" });
            }),
            check: (settled) => {
              const newest = listAt(settled ? changes : newestHeard);
              pages.forEach((page, index) => {
                if (page.closed) return;
                const reached = SITES.filter(
                  (site) =>
                    page.opened.allow({ url: `http://${site}/`, topLevel: false }) ||
                    guards[index]?.listed?.(site),
                );
                if (settled) expect(reached).toEqual(SITES.filter((site) => newest.includes(site)));
                else expect(newest).toEqual(expect.arrayContaining(reached));
              });
            },
          };
        });
    // An order that ended early would check nothing.
    expect(played).toBeGreaterThan(100);
  });
});
