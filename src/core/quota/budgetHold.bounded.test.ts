import { OPENROUTER_PROVIDER_ID } from "@shared/budgetProviders";
import { DEFAULT_COST_LIMIT } from "@shared/costLimit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ownAllowance } from "../accounts/ownAccounts";
import { absentKeychain } from "../host";
import { vault } from "../pi/customApiAccountsFixture";
import { homeUsage } from "../storage/homeUsage";
import { crewAccountStop } from "./accountStops";
import { startHomeQuota } from "./homeQuota";

/**
 * A spent spending budget stops the spending (outside issue #3155;
 * docs/quota.md, "A spending budget").
 *
 * The rule, in plain words: an account whose replies this period cost as much
 * as its budget takes no crew work until the period ends or the budget is
 * raised or removed, whatever else happens to the account; below its budget,
 * the budget never stops it. An account keeps one hold, so while its sign-in is
 * lost that hold says so in the budget's place, and names the budget again once
 * the sign-in is back.
 *
 * A bounded check: every order of up to three of the events below, on the
 * real account vault, usage ledger, home allowance readings and crew stop
 * rule. Each order starts on a new day, so it starts with nothing spent. The
 * expected answer comes from the events alone.
 */

const DAY = 24 * 60 * 60_000;
/** Midday, so an order's events stay in one calendar day in every time zone here. */
const START = new Date(2026, 9, 5, 12).getTime();
const REPLY_USD = 4;
const LOW = 4;
const HIGH = 10;

const EVENTS = [
  "a reply is paid",
  "allowances are read again",
  "Try again",
  "the provider refuses",
  "the login changes",
  "the sign-in is lost",
  "the sign-in is back",
  "pause",
  "pause ends",
  "low budget saved",
  "high budget saved",
  "budget removed",
  "the day ends",
] as const;
type Event = (typeof EVENTS)[number];

afterEach(() => {
  vi.useRealTimers();
});

async function budgeted() {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  const world = vault();
  const db = freshDatabase();
  const served = { read: () => undefined, retryDeferred: async () => {} } as never;
  const homeQuota = startHomeQuota({
    standIns: {},
    db,
    own: {
      vault: world.vault,
      served,
      allowance: ownAllowance(
        { vault: world.vault, served, readAccount: async () => {} },
        {
          access: async () => undefined,
          configDir: () => scratchDir("budget-hold-claude-"),
          keychain: absentKeychain,
          mayAsk: true,
        },
      ),
    },
    auth: { catalogModels: () => [] } as never,
    broadcast: () => {},
  });
  const usage = homeUsage(db, {
    appLimit: () => DEFAULT_COST_LIMIT,
    projectLimit: () => null,
    isTask: () => false,
    hearEvents: () => {},
    spent: homeQuota.noteSpend,
  });
  const account = await world.vault.add(OPENROUTER_PROVIDER_ID, "api_key", {
    notify: () => {},
    prompt: async () => "sk-or-v1-0000000000000000",
    openExternal: async () => {},
  });
  let logins = 0;
  let spent = 0;
  let budget: number | undefined;
  let paused = false;
  let signedOut = false;
  const save = async (usd: number | null) => {
    budget = usd ?? undefined;
    await homeQuota.setBudget(account.id, usd === null ? null : { usd, period: "day" });
  };
  const does: Record<Event, () => void | Promise<void>> = {
    "a reply is paid": () => {
      spent += REPLY_USD;
      usage.recordUsage({
        taskId: "budget-task",
        accountId: account.id,
        model: { provider: account.providerId, id: "openai/gpt-6.3" },
        usage: { input: 1_000, output: 200, cost: REPLY_USD, costSource: "listed-prices" },
      });
    },
    "allowances are read again": async () => {
      await homeQuota.quota.refresh("demand");
    },
    "Try again": () => world.vault.tryPastSpent(account.id),
    "the provider refuses": () =>
      world.vault.noteCutOff(account.id, {
        class: "no_headroom",
        resetsAt: Date.now() + 60 * 60_000,
      }),
    "the login changes": () => {
      signedOut = false;
      world.vault.noteCredentialRead(account.id, { login: `key-${++logins}` });
      world.vault.noteCredentialRead(account.id, { login: `key-${++logins}` });
    },
    "the sign-in is lost": () => {
      signedOut = true;
      world.vault.noteCutOff(account.id, { class: "signed_out" });
    },
    "the sign-in is back": () => {
      signedOut = false;
      world.vault.noteAccepted(account.id);
    },
    pause: () => {
      paused = true;
      world.vault.setEnabled(account.id, false);
    },
    "pause ends": () => {
      paused = false;
      world.vault.setEnabled(account.id, true);
    },
    "low budget saved": () => save(LOW),
    "high budget saved": () => save(HIGH),
    "budget removed": () => save(null),
    "the day ends": () => {
      spent = 0;
      vi.setSystemTime(Date.now() + DAY);
    },
  };
  return {
    does,
    /** A new day on the low budget, signed in and not paused. */
    async begin() {
      await does["the sign-in is back"]();
      await does["pause ends"]();
      await does["the day ends"]();
      await does["budget removed"]();
      await does["low budget saved"]();
    },
    stops: () =>
      crewAccountStop(
        world.vault.viewsNow().find((view) => view.id === account.id),
        homeQuota.quota.latest(),
        Date.now(),
      ),
    /** The budget the account's own hold names, which placed work and the crew's wakes read. */
    held: () => world.vault.cutOff(account.id)?.budget?.usd,
    signedOut: () => world.vault.cutOff(account.id)?.class === "signed_out",
    /** What the rule says, from the events alone. */
    expected: () => ({
      paused,
      signedOut,
      budget: !paused && budget !== undefined && spent >= budget ? budget : undefined,
    }),
  };
}

function orders(length: number): Event[][] {
  if (length === 0) return [[]];
  return orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}
const ORDERS = [1, 2, 3].flatMap(orders);

describe("an account with a spending budget", () => {
  it.each(EVENTS)(
    "takes no crew work exactly while its budget is spent, in every order from: %s",
    async (first) => {
      const mine = ORDERS.filter((order) => order[0] === first);
      expect(mine).toHaveLength(1 + EVENTS.length + EVENTS.length ** 2);
      const run = await budgeted();
      for (const order of mine) {
        await run.begin();
        for (const event of ["a reply is paid", ...order] as Event[]) {
          await run.does[event]();
          const stop = run.stops();
          const expected = run.expected();
          // A lost sign-in takes no work already, so a spent budget's stop is not asked for then.
          const stopAsked = !expected.signedOut || expected.budget === undefined;
          expect({
            order,
            event,
            paused: stop?.class === "paused",
            signedOut: run.signedOut(),
            budget: !stopAsked
              ? expected.budget
              : stop?.class === "no_headroom"
                ? stop.budget?.usd
                : undefined,
            // Nor is a paused account's hold: the pause already stops its work.
            held: expected.paused ? undefined : run.held(),
          }).toEqual({
            order,
            event,
            ...expected,
            held: expected.signedOut ? undefined : expected.budget,
          });
        }
      }
    },
  );
});
