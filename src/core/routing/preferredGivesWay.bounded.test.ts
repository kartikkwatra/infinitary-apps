import type { QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { SettingsStore } from "../storage/settingsStore";
import { type AccountPool, AccountSelector } from "./accountRouter";
import { PlacedWorkScores } from "./placedWork";

/**
 * #921's approved plan, as two rules for crew work.
 *
 * A preferred account in the near-floor band (10% or less left) gives way
 * exactly when another crew account of the provider that can serve the work
 * is in the room or conserve band, or the first mate's account is shared;
 * otherwise it wins while it serves.
 *
 * The first mate's account, when not preferred, is taken exactly when no
 * other account can serve the work on its included allowance, or when it is
 * shared: it has more than 15% left and every other account that can serve
 * has 10% or less. No state below is on credits; `accountPolicy.test.ts`
 * holds sharing beside one that is.
 *
 * An account with more than 10% whose score cannot be measured is in neither
 * band, so it is neither given way to nor shared, and it is not one with 10%
 * or less. Decision-model picks and a provider with one active account keep
 * the preferred account.
 *
 * A bounded check on the real selector (`AccountSelector`), over readings as
 * the sensor writes them and the app's own placed-work scores, with no work
 * placed: every combination of three accounts in the twelve states below,
 * with one of them preferred or none, with no first mate's account or any of
 * the three, on a provider that spreads work and one with a single active
 * account.
 */

const NOW = Date.parse("2026-12-03T12:00:00Z");
const HOUR = 3_600_000;
const ACCOUNTS = ["a", "b", "c"] as const;
const PREFERRED = "a";
const SPREAD = { provider: "anthropic-claude", row: "claude", model: "claude-opus-5-5" };
const ONE_ACTIVE = { provider: "google-antigravity", row: "antigravity", model: "gemini-3.1-pro" };

type State = {
  name: string;
  percent?: number;
  /** Hours to the five-hour window's reset: few leaves room, many has it run out first. */
  resetsIn?: number;
  heldSpent?: true;
  signedOut?: true;
  /** Whether it can take work at all, and whether it is in the room or conserve band: typed from the plan. */
  serves: boolean;
  healthy: boolean;
  /** Whether crew work may share it when it is the first mate's: typed from the plan. */
  shareable?: true;
};
const STATES: readonly State[] = [
  { name: "0%", percent: 0, resetsIn: 1, serves: false, healthy: false },
  { name: "1%", percent: 1, resetsIn: 1, serves: true, healthy: false },
  { name: "10%", percent: 10, resetsIn: 1, serves: true, healthy: false },
  { name: "11%, runs out", percent: 11, resetsIn: 4, serves: true, healthy: true },
  { name: "11%, lasts", percent: 11, resetsIn: 0.25, serves: true, healthy: true },
  { name: "15%", percent: 15, resetsIn: 1, serves: true, healthy: true },
  { name: "16%", percent: 16, resetsIn: 1, serves: true, healthy: true, shareable: true },
  { name: "94%", percent: 94, resetsIn: 1, serves: true, healthy: true, shareable: true },
  { name: "94%, resetting now", percent: 94, resetsIn: 0, serves: true, healthy: false },
  { name: "no reading", serves: true, healthy: false },
  {
    name: "94% but held as spent",
    percent: 94,
    resetsIn: 1,
    heldSpent: true,
    serves: false,
    healthy: false,
  },
  {
    name: "94% but signed out",
    percent: 94,
    resetsIn: 1,
    signedOut: true,
    serves: false,
    healthy: false,
  },
];
const NEARLY_SPENT = ["1%", "10%"];

type Case = Record<(typeof ACCOUNTS)[number], State>;

const database = freshDatabase();
const placedWork = new PlacedWorkScores(database, new SettingsStore(database));

function selectorOver(
  c: Case,
  on: typeof SPREAD,
  flagship: string | null,
  bands: Set<string>,
  preferred: string | undefined,
) {
  const snapshot: QuotaSnapshotView = {
    generatedAt: new Date(NOW).toISOString(),
    fetchedAt: NOW,
    providers: ACCOUNTS.flatMap((id) => {
      const { percent, resetsIn = 1 } = c[id];
      return percent === undefined
        ? []
        : [
            {
              provider: on.row,
              label: on.row,
              accountId: id,
              status: "ok" as const,
              stale: false,
              windows: [
                {
                  id: "five_hour",
                  label: "session",
                  percentRemaining: percent,
                  resetsAtMs: NOW + resetsIn * HOUR,
                  windowSeconds: 5 * 3600,
                },
              ],
            },
          ];
    }),
  };
  const pool: AccountPool = {
    list: () => ACCOUNTS.map((id) => ({ id, providerId: on.provider, label: id, enabled: true })),
    pinnedAccount: () => preferred,
    connectedSync: (id) => !c[id as "a"].signedOut,
    withheldReason: () => undefined,
    markSelected: () => {},
    heldSpent: (id) => c[id as "a"].heldSpent === true,
  };
  const switches: boolean[] = [];
  const selector = new AccountSelector({
    pool,
    placedWork,
    onCrewPick: (pick) => switches.push(pick.passedOver !== undefined),
    quota: { latest: () => snapshot },
    flagshipAccountId: () => flagship,
    now: () => NOW,
    decisions: {
      recordAccount: (input) => {
        if (input.facts?.kind === "account-candidates")
          for (const fact of input.facts.candidates) if (fact.band) bands.add(fact.band);
        return 0;
      },
      latestRouting: () => undefined,
    },
  });
  return { selector, switches };
}

describe("the crew's account choice, across every bounded case", () => {
  it("passes over a nearly spent preferred account, and shares the first mate's only above 15%", async () => {
    const bands = new Set<string>();
    let checked = 0;
    let gaveWay = 0;
    let shared = 0;
    for (const a of STATES)
      for (const b of STATES)
        for (const third of STATES)
          for (const flagship of [null, ...ACCOUNTS]) {
            const c: Case = { a, b, c: third };
            const context = `${ACCOUNTS.map((id) => `${id}:${c[id].name}`).join(" ")} firstmate:${flagship}`;
            const others = ACCOUNTS.filter((id) => id !== flagship && c[id].serves);
            const shares =
              flagship !== null &&
              c[flagship].shareable === true &&
              others.every((id) => NEARLY_SPENT.includes(c[id].name));
            const healthier = (["b", "c"] as const).filter((id) =>
              id === flagship ? shares : c[id].healthy,
            );
            const { selector: spread, switches } = selectorOver(
              c,
              SPREAD,
              flagship,
              bands,
              PREFERRED,
            );
            const crew = { model: SPREAD.model };
            const start = await spread.pickForSpawn("task", SPREAD.provider, crew);
            start.record();
            start.selected();
            // The router ranks the provider on this answer, so it must be the start's own.
            const ranked = spread.crewAccount(SPREAD.provider, SPREAD.model);
            if (start.accountId) expect(ranked, `ranked ${context}`).toBe(start.accountId);
            const givesWay = NEARLY_SPENT.includes(a.name) && healthier.length > 0;
            // Activity's line rests on this: a switch is reported exactly when one happens.
            expect(switches, `switch ${context}`).toEqual(start.accountId ? [givesWay] : []);
            if (givesWay) {
              gaveWay += 1;
              expect(healthier, `crew ${context}`).toContain(start.accountId);
            } else if (a.serves) expect(start.accountId, `crew ${context}`).toBe(PREFERRED);
            else expect(start.accountId, `crew ${context}`).not.toBe(PREFERRED);

            // With none preferred, the first mate's account goes last but for sharing.
            const { selector: free } = selectorOver(c, SPREAD, flagship, bands, undefined);
            const picked = (await free.pickForSpawn("task", SPREAD.provider, crew)).accountId;
            if (picked)
              expect(free.crewAccount(SPREAD.provider, SPREAD.model), `ranked ${context}`).toBe(
                picked,
              );
            if (flagship && c[flagship].serves) {
              const taken = others.length === 0 || shares;
              expect(picked === flagship, `free ${context}`).toBe(taken);
              if (others.length > 0 && shares) shared += 1;
            }

            const decision = (await spread.pickForSpawn("task", SPREAD.provider)).accountId;
            if (a.serves) expect(decision, `decision ${context}`).toBe(PREFERRED);
            const unpinned = (await free.pickForSpawn("task", SPREAD.provider)).accountId;
            if (flagship && others.length > 0)
              expect(unpinned, `free decision ${context}`).not.toBe(flagship);

            const { selector: single } = selectorOver(c, ONE_ACTIVE, flagship, bands, PREFERRED);
            const active = await single.pickForSpawn("task", ONE_ACTIVE.provider, {
              model: ONE_ACTIVE.model,
            });
            expect(active.accountId, `one active ${context}`).toBe(
              a.serves ? PREFERRED : undefined,
            );
            checked += 1;
          }
    expect(checked).toBe(12 ** 3 * 4);
    // By hand, for each of the preferred account's 2 nearly spent states: 95 of the 144 pairs of
    // others hold a healthy one while the first mate's is neither (none or the preferred). While it
    // is one of the two, 60 have the other healthy, and 10 more share it: 2 shareable states beside
    // the other's 3 that cannot serve and 2 nearly spent.
    expect(gaveWay).toBe(2 * (2 * 95 + 2 * (60 + 10)));
    // By hand, for each of the 3 accounts as the first mate's: 2 shareable states beside the 16 pairs
    // of others that are nearly spent and serving, or cannot serve, with at least one serving.
    expect(shared).toBe(3 * 2 * 16);
    // The states reach both bands the preferred account gives way to.
    expect([...bands]).toEqual(expect.arrayContaining(["room", "conserve", "near_floor"]));
  }, 60_000);
});
