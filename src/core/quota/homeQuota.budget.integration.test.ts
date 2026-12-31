import { budgetPeriod } from "@shared/budget";
import { OPENROUTER_PROVIDER_ID } from "@shared/budgetProviders";
import { DEFAULT_COST_LIMIT } from "@shared/costLimit";
import { BEDROCK_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
} from "../../../tests/e2e/accountFixtures";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ownAllowance } from "../accounts/ownAccounts";
import { absentKeychain } from "../host";
import { fixture, input, vault } from "../pi/customApiAccountsFixture";
import { homeUsage } from "../storage/homeUsage";
import { UsageStore } from "../storage/usageStore";
import { crewAccountStop } from "./accountStops";
import type { BudgetCopy } from "./budgetRows";
import { startHomeQuota } from "./homeQuota";

/**
 * A spending budget on a custom connection (docs/quota.md, "A spending
 * budget"; INF-9941's plan, part 2): the home turns the period's priced
 * spend in its usage ledger into a reading, so the connection's model joins
 * the catalog as measured and a spent budget holds the account until the
 * period ends. Missing spend is never zero.
 *
 * Real parts: the account vault and its custom connection owner, the
 * home's allowance readings, its usage ledger and model catalog, and the
 * hold. Stand-in: the gateway (a local server) that checks the model.
 */

// Integration (docs/test-cohorts.md): each case starts a local server.
vi.setConfig({ testTimeout: 20_000 });

const MODEL = "operator-model";
const BEDROCK_MODEL = "us.anthropic.claude-sonnet-5-5";
/** The person's price for the model, in US dollars per million tokens. */
const PRICED = { input: 3, output: 15 };

/**
 * A home with one checked connection whose model has `cost`, or no price with null. `more` are
 * further models of it, with the same price.
 */
async function home(
  cost: { input?: number; output?: number } | null = PRICED,
  more: readonly string[] = [],
) {
  const api = await fixture();
  const world = vault();
  const db = freshDatabase();
  const usage = new UsageStore(db);
  const root = scratchDir("budget-home-");
  const served = { read: () => undefined, retryDeferred: async () => {} } as never;
  const allowance = ownAllowance(
    { vault: world.vault, served, readAccount: async () => {} },
    {
      access: async () => undefined,
      configDir: () => `${root}/.claude`,
      keychain: absentKeychain,
      mayAsk: true,
    },
  );
  const homeQuota = startHomeQuota({
    standIns: {},
    db,
    own: { vault: world.vault, served, allowance },
    auth: { catalogModels: () => [] } as never,
    broadcast: () => {},
  });
  const base = input(api.baseUrl);
  const draft = world.vault.customPrepare({
    ...base,
    label: "Team gateway",
    models: base.models
      .flatMap((model) => [model, ...more.map((id) => ({ ...model, id }))])
      .map((model) => ({ ...model, ...(cost ? { cost } : {}) })),
  });
  for (const model of [MODEL, ...more]) await world.vault.customCheck(draft.draftId ?? "", model);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  return {
    vault: world.vault,
    homeQuota,
    account,
    /** One reply on the connection now, as the ledger records a turn: a cost, or none when unpriced. */
    reply(costUsd: number | undefined, counted = true) {
      usage.record({
        taskId: "budget-task",
        accountId: account.id,
        model: { provider: account.providerId, id: MODEL },
        usage: {
          ...(counted ? { input: 1_000, output: 200 } : {}),
          ...(costUsd !== undefined ? { cost: costUsd, costSource: "listed-prices" as const } : {}),
        },
        at: Date.now(),
      });
    },
    row: () =>
      homeQuota.quota.latest()?.providers.find((provider) => provider.accountId === account.id),
    catalogRow: () =>
      homeQuota.quota
        .latestModels()
        ?.models.find((model) => model.provider === account.providerId && model.id === MODEL),
  };
}

describe("a spending budget on a custom connection", () => {
  it("reads the day's priced spend as the allowance left, and its model joins the catalog as measured", async () => {
    const run = await home();
    await run.homeQuota.quota.refresh("demand");
    expect(run.row()).toBeUndefined();
    expect(run.catalogRow()).toBeUndefined();

    await run.homeQuota.setBudget(run.account.id, { usd: 10, period: "day" });
    const { end } = budgetPeriod("day", Date.now());
    expect(run.row()).toMatchObject({
      status: "ok",
      label: "Team gateway",
      windows: [{ id: "budget", percentRemaining: 100, resetsAtMs: end }],
      budget: { usd: 10, period: "day", spent: 0, partial: false },
    });
    expect(run.catalogRow()).toMatchObject({ effectivePercentRemaining: 100 });

    run.reply(7.5);
    run.reply(undefined, false);
    await run.homeQuota.quota.refresh("demand");
    expect(run.row()?.windows).toMatchObject([{ percentRemaining: 25 }]);
    expect(run.row()?.budget).toEqual({ usd: 10, period: "day", spent: 7.5, partial: true });
    expect(run.catalogRow()).toMatchObject({ effectivePercentRemaining: 25 });
    expect(run.vault.cutOff(run.account.id)).toBeUndefined();
  });

  it("holds the account at a spent budget until the day ends, and a larger budget ends the hold", async () => {
    const run = await home();
    await run.homeQuota.setBudget(run.account.id, { usd: 5, period: "day" });
    run.reply(6);
    await run.homeQuota.quota.refresh("demand");
    expect(run.row()?.windows).toMatchObject([{ percentRemaining: 0 }]);
    expect(run.vault.cutOff(run.account.id)).toMatchObject({
      class: "no_headroom",
      resetsAt: budgetPeriod("day", Date.now()).end,
    });

    await run.homeQuota.setBudget(run.account.id, { usd: 20, period: "day" });
    expect(run.row()?.windows).toMatchObject([{ percentRemaining: 70 }]);
    expect(run.vault.cutOff(run.account.id)).toBeUndefined();
  });

  // A month's whole read can stall the window (docs/usage.md, "A pay-per-use
  // account's month"), so a month budget adds to the month line's folded read.
  it("reads a month budget from the month line's folded read, adding each refresh's new replies", async () => {
    const run = await home();
    const wholePeriod = vi.spyOn(UsageStore.prototype, "spendBetween");
    try {
      await run.homeQuota.setBudget(run.account.id, { usd: 10, period: "month" });
      run.reply(2);
      await run.homeQuota.quota.refresh("demand");
      expect(run.row()?.budget).toEqual({ usd: 10, period: "month", spent: 2, partial: false });
      run.reply(3);
      await run.homeQuota.quota.refresh("demand");
      expect(run.row()?.budget).toEqual({ usd: 10, period: "month", spent: 5, partial: false });
      expect(run.row()?.windows).toMatchObject([
        { percentRemaining: 50, resetsAtMs: budgetPeriod("month", Date.now()).end },
      ]);
      expect(wholePeriod).not.toHaveBeenCalled();
    } finally {
      wholePeriod.mockRestore();
    }
  });

  it("reads no allowance from replies with no price, so the model stays out of the catalog", async () => {
    const run = await home();
    await run.homeQuota.setBudget(run.account.id, { usd: 10, period: "month" });
    run.reply(undefined);
    run.reply(undefined, false);
    await run.homeQuota.quota.refresh("demand");
    expect(run.row()).toBeUndefined();
    expect(run.catalogRow()).toBeUndefined();
  });

  it("refuses a budget while a model has no price", async () => {
    const run = await home(null);
    await expect(
      run.homeQuota.setBudget(run.account.id, { usd: 10, period: "week" }),
    ).rejects.toThrow(MODEL);
    expect(run.vault.budget(run.account.id)).toBeUndefined();
  });

  // The approved ask keeps text served to a model whole: this refusal is what the first mate's
  // budget action answers, and it opens no rows (docs/named-lists.md, "What a model reads").
  it("names every model without a price in its refusal, however many there are", async () => {
    const more = ["maple-1", "maple-2", "maple-3", "maple-4"];
    const run = await home(null, more);
    await expect(
      run.homeQuota.setBudget(run.account.id, { usd: 10, period: "week" }),
    ).rejects.toThrow([MODEL, ...more].join(", "));
  });

  it("refuses a budget on a connection whose models are all Free", async () => {
    const run = await home({ input: 0, output: 0 });
    await expect(
      run.homeQuota.setBudget(run.account.id, { usd: 10, period: "week" }),
    ).rejects.toThrow("Free");
    expect(run.vault.budget(run.account.id)).toBeUndefined();
  });
});

/**
 * The captain's answer on this change's review (INF-10023): OpenRouter and
 * Amazon Bedrock list each model once for all of a provider's accounts, so
 * the home measures them by budget only while every enabled account has
 * one, and a second account without a budget keeps ranking as today.
 */
describe("a spending budget on one of two OpenRouter accounts", () => {
  it("leaves OpenRouter out of the catalog until every account has a budget", async () => {
    const world = vault();
    const db = freshDatabase();
    const root = scratchDir("budget-openrouter-home-");
    const served = { read: () => undefined, retryDeferred: async () => {} } as never;
    const allowance = ownAllowance(
      { vault: world.vault, served, readAccount: async () => {} },
      {
        access: async () => undefined,
        configDir: () => `${root}/.claude`,
        keychain: absentKeychain,
        mayAsk: true,
      },
    );
    const homeQuota = startHomeQuota({
      standIns: {},
      db,
      own: { vault: world.vault, served, allowance },
      auth: { catalogModels: () => [] } as never,
      broadcast: () => {},
    });
    const bridge = {
      notify: () => {},
      prompt: async () => "sk-or-v1-0000000000000000",
      openExternal: async () => {},
    };
    const work = await world.vault.add(OPENROUTER_PROVIDER_ID, "api_key", bridge);
    const personal = await world.vault.add(OPENROUTER_PROVIDER_ID, "api_key", bridge);
    const openRouterRows = () =>
      homeQuota.quota
        .latestModels()
        ?.models.filter((model) => model.provider === OPENROUTER_PROVIDER_ID) ?? [];

    await homeQuota.setBudget(work.id, { usd: 10, period: "day" });
    expect(
      homeQuota.quota.latest()?.providers.find((row) => row.accountId === work.id)?.windows,
    ).toMatchObject([{ id: "budget", percentRemaining: 100 }]);
    expect(openRouterRows()).toEqual([]);
    // A rebuild with no new reading (a model list landed) keeps the rule too.
    homeQuota.quota.recatalog();
    expect(openRouterRows()).toEqual([]);

    await homeQuota.setBudget(personal.id, { usd: 5, period: "week" });
    expect(openRouterRows().length).toBeGreaterThan(0);
    expect(openRouterRows()[0]).toMatchObject({ effectivePercentRemaining: 100 });
  });
});

/**
 * Outside issue #3155: a budget was compared only when allowances were read
 * again, every five minutes, so work went on spending past it for minutes.
 * The reply that spends a budget now holds the account, with no refresh. Real
 * parts: the ledger's owner as the app wires it, the home's allowance
 * readings, the vault's hold and the crew's stop rule.
 */
describe("a reply that spends its account's budget", () => {
  function booked(
    seed?: (userDataDir: string) => void,
    copies: () => BudgetCopy[] = () => [],
    /** An earlier run's vault and ledger, as a restart finds them. */
    saved?: { world: ReturnType<typeof vault>; db: ReturnType<typeof freshDatabase> },
  ) {
    const world = saved?.world ?? vault(seed);
    const db = saved?.db ?? freshDatabase();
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
            configDir: () => scratchDir("budget-reply-claude-"),
            keychain: absentKeychain,
            mayAsk: true,
          },
        ),
      },
      auth: { catalogModels: () => [] } as never,
      broadcast: () => {},
      copies,
    });
    const usage = homeUsage(db, {
      appLimit: () => DEFAULT_COST_LIMIT,
      projectLimit: () => null,
      isTask: () => false,
      hearEvents: () => {},
      spent: homeQuota.noteSpend,
    });
    return { vault: world.vault, homeQuota, usage, saved: { world, db } };
  }

  const bridge = {
    notify: () => {},
    prompt: async () => "sk-or-v1-0000000000000000",
    openExternal: async () => {},
  };
  // A Bedrock sign-in asks AWS which models answer, so this account is one saved before.
  const savedBedrock = (userDataDir: string) => {
    const id = "acct_bedrock_budget";
    seedAccountStore(userDataDir, BEDROCK_PROVIDER_ID, id);
    seedAccountAuth(userDataDir, BEDROCK_PROVIDER_ID, id, {
      [BEDROCK_PROVIDER_ID]: {
        type: "api_key",
        key: "disposable-bedrock-key",
        env: { AWS_REGION: "us-west-2", INFINITARY_BEDROCK_MODELS: BEDROCK_MODEL },
      },
    });
    seedAccountRegistry(userDataDir, [
      {
        id,
        providerId: BEDROCK_PROVIDER_ID,
        kind: "api_key",
        label: "Amazon Bedrock",
        enabled: true,
        createdAt: Date.parse("2026-11-20T00:00:00Z"),
      },
    ]);
  };
  const accounts = {
    "a custom connection": async (home: ReturnType<typeof booked>) => {
      const base = input((await fixture()).baseUrl);
      const draft = home.vault.customPrepare({
        ...base,
        models: base.models.map((model) => ({ ...model, cost: PRICED })),
      });
      await home.vault.customCheck(draft.draftId ?? "", MODEL);
      return home.vault.customSave(draft.draftId ?? "", false);
    },
    OpenRouter: (home: ReturnType<typeof booked>) =>
      home.vault.add(OPENROUTER_PROVIDER_ID, "api_key", bridge),
    "Amazon Bedrock": async (home: ReturnType<typeof booked>) => {
      const [saved] = home.vault.list();
      if (!saved) throw new Error("the saved Bedrock account was not read");
      return saved;
    },
  };

  it.each(Object.keys(accounts) as (keyof typeof accounts)[])(
    "holds %s at once, and only a raised budget ends the hold",
    async (kind) => {
      const home = booked(kind === "Amazon Bedrock" ? savedBedrock : undefined);
      const account = await accounts[kind](home);
      const reply = (costUsd: number) =>
        home.usage.recordUsage({
          taskId: "budget-task",
          accountId: account.id,
          model: { provider: account.providerId, id: MODEL },
          usage: { input: 1_000, output: 200, cost: costUsd, costSource: "listed-prices" },
        });
      const stop = () =>
        crewAccountStop(
          home.vault.viewsNow().find((view) => view.id === account.id),
          home.homeQuota.quota.latest(),
          Date.now(),
        );
      const budget = { usd: 4, period: "day" } as const;
      await home.homeQuota.setBudget(account.id, budget);

      reply(3.9);
      expect(home.vault.cutOff(account.id)).toBeUndefined();
      expect(stop()).toBeUndefined();

      reply(0.2);
      const held = {
        class: "no_headroom",
        resetsAt: budgetPeriod("day", Date.now()).end,
        budget,
      };
      expect(home.vault.cutOff(account.id)).toMatchObject(held);
      expect(stop()).toEqual(held);
      expect(home.homeQuota.budgetRowOf(account.id)?.budget).toMatchObject({ spent: 4.1 });

      // Try again and a key replaced by another both used to end it.
      home.vault.tryPastSpent(account.id);
      home.vault.noteCredentialRead(account.id, { login: "first-key" });
      home.vault.noteCredentialRead(account.id, { login: "second-key" });
      expect(stop()).toEqual(held);

      // A budget raised to less than what is spent holds with no turn in between.
      const saving = home.homeQuota.setBudget(account.id, { usd: 4.05, period: "day" });
      expect(stop()).toMatchObject({ budget: { usd: 4.05 } });
      await saving;
      await home.homeQuota.setBudget(account.id, { usd: 20, period: "day" });
      expect(stop()).toBeUndefined();
    },
  );

  // Review of outside issue #3155: a restart's first reading misses what other
  // computers spent until they answer, and that lower sum ended the hold.
  it("keeps a budget's hold after a restart that knows no copy yet, until a Save raises it", async () => {
    const COPY_ID = "acct_copy_on_mini";
    let homeId = "";
    const before = booked(undefined, () => [{ accountId: COPY_ID, home: homeId }]);
    const account = await accounts["a custom connection"](before);
    homeId = account.id;
    const budget = { usd: 4, period: "day" } as const;
    await before.homeQuota.setBudget(account.id, budget);
    for (const [accountId, cost] of [
      [account.id, 1],
      [COPY_ID, 3.5],
    ] as const)
      before.usage.recordUsage({
        taskId: "budget-task",
        accountId,
        model: { provider: account.providerId, id: MODEL },
        usage: { input: 1_000, output: 200, cost, costSource: "listed-prices" },
      });
    const held = before.vault.cutOff(account.id);
    expect(held).toMatchObject({ class: "no_headroom", budget });

    const after = booked(undefined, () => [], before.saved);
    await after.homeQuota.quota.refresh("demand");
    expect(after.homeQuota.budgetRowOf(account.id)?.budget).toMatchObject({ spent: 1 });
    expect(after.vault.cutOff(account.id)).toEqual(held);

    // A budget no larger is spent by the same replies, known here or not.
    await after.homeQuota.setBudget(account.id, { usd: 3, period: "day" });
    expect(after.vault.cutOff(account.id)).toMatchObject({ budget: { usd: 3, period: "day" } });
    await after.homeQuota.setBudget(account.id, { usd: 20, period: "day" });
    expect(after.vault.cutOff(account.id)).toBeUndefined();
  });

  // Review of outside issue #3155: an expired Bedrock sign-in took the hold's
  // place, and kept work started on the spent budget once it was back.
  it("holds a spent budget again as a lost sign-in ends, before the crew hears of it", async () => {
    const home = booked(savedBedrock);
    const account = await accounts["Amazon Bedrock"](home);
    const budget = { usd: 4, period: "day" } as const;
    await home.homeQuota.setBudget(account.id, budget);
    home.usage.recordUsage({
      taskId: "budget-task",
      accountId: account.id,
      model: { provider: account.providerId, id: BEDROCK_MODEL },
      usage: { input: 1_000, output: 200, cost: 5, costSource: "listed-prices" },
    });
    home.vault.noteCutOff(account.id, { class: "signed_out" });
    expect(home.vault.cutOff(account.id)?.class).toBe("signed_out");
    const heard: unknown[] = [];
    await Promise.resolve();
    home.vault.onCutOffChange((id) => heard.push(home.vault.cutOff(id)?.budget));

    home.vault.noteAccepted(account.id);

    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
    expect(heard[0]).toEqual(budget);
  });
});
