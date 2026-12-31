import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAuthFailureMessage, type OpenRouterRefusalKind } from "@shared/authFailure";
import { LIVE_VOICE_APPROVAL_VERSION } from "@shared/liveVoice";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatRefusal,
  type KeyBudget,
  keyAnswer,
  messagesRefusal,
  type OpenRouterAnswer,
  type OpenRouterStandIn,
  startOpenRouterStandIn,
} from "../../../tests/helpers/openRouterStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createOwnAccounts } from "../accounts/ownAccounts";
import { LiveVoiceModels } from "../call/liveVoiceModels";
import { VoiceStandIn } from "../call/voiceStandIn";
import { ProviderDecisionModel } from "../decisions/providerDecisionModel";
import { absentKeychain } from "../host";
import { servedStartersFile } from "../models/servedStarters";
import type { ModelSession, SessionEvent } from "../session/session";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import type { AccountVault } from "./accountVault";
import { fixture, input, vaults } from "./customApiAccountsFixture";
import { PiAccountBackend } from "./piAccountBackend";
import { createPiSessionFactory } from "./session";

/**
 * A spending limit set at OpenRouter (docs/quota.md, "A limit set at
 * OpenRouter"): the person's words are that such a limit is managed at
 * OpenRouter, so its refusal is a spent limit there, never a lost sign-in,
 * and a refused key is never a spent limit. Real sessions, accounts and
 * sockets; OpenRouter is a stand-in answering with its documented bodies.
 */

// A custom connection at openrouter.ai keeps its real name in the test, and
// that name answers this computer.
vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...real,
    lookup: (name: string, options: never) =>
      name === "openrouter.ai"
        ? Promise.resolve([{ address: "127.0.0.1", family: 4 }])
        : real.lookup(name, options),
  };
});

const stands: OpenRouterStandIn[] = [];
afterEach(async () => {
  for (const stand of stands.splice(0)) await stand.close();
});

const RESET = "2099-01-02T00:00:00.000Z";
const LATER = "2099-01-05T00:00:00.000Z";
const RESET_AT = Date.parse(RESET);
const LATER_AT = Date.parse(LATER);
const FIGURES = `$4.00 of $4.00 used; resets ${RESET}.`;
const KEY = "sk-or-v1-0000000000000000";

const budget = (scope: string, spend: number, resets_at: string | null = RESET): KeyBudget => ({
  scope,
  limit_usd: 4,
  spend_usd: spend,
  resets_at,
});
const NO_LIMIT = keyAnswer({ limit: null, remaining: null });
const MONEY_LEFT = keyAnswer({ limit: 4, remaining: 1.5 }, [budget("key_limit", 2.5)]);
const SPENT = keyAnswer({ limit: 4, remaining: 0 }, [budget("key_limit", 4)]);
const REJECTED: OpenRouterAnswer = {
  status: 401,
  body: { error: { code: 401, message: "User not found." } },
};

const spentLimit = (source: string, scope: string, resets_at: string | null = RESET) =>
  chatRefusal(403, `Budget limit exceeded (daily limit). ${FIGURES}`, {
    limit_source: source,
    scope,
    limit_usd: 4,
    spend_usd: 4,
    resets_at,
  });
const KEY_LIMIT_402 = chatRefusal(
  402,
  "This request requires more credits than the key's limit allows.",
  { limit_source: "openrouter_key_limit", remedy_hint: "Raise the key's credit limit." },
);
const MESSAGES_403 = messagesRefusal(
  403,
  "permission_error",
  "permission_denied",
  `Budget limit exceeded (daily limit). ${FIGURES}`,
);
const MESSAGES_402 = messagesRefusal(
  402,
  "billing_error",
  "payment_required",
  "Insufficient credits. Add more credits and retry the request.",
);

/** An OpenRouter key on this computer's own accounts, its requests and key reads answered by the stand-in. */
async function openRouter() {
  const upstream = await fixture();
  const stand = await startOpenRouterStandIn(Number(new URL(upstream.baseUrl).port));
  stands.push(stand);
  const dataDir = scratchDir("openrouter-refusal-");
  const modelsPath = join(dataDir, "pi-base", "models.json");
  mkdirSync(dirname(modelsPath), { recursive: true });
  const api = `http://127.0.0.1:${stand.port}/api/v1`;
  writeFileSync(modelsPath, JSON.stringify({ providers: { openrouter: { baseUrl: api } } }));
  const own = createOwnAccounts({
    paths: { accountsDir: join(dataDir, "accounts") },
    servedStarters: {
      store: () => servedStartersFile(join(dataDir, "served-starters.json")),
      url: undefined,
      starters: false,
    },
    store: {
      pi: new PiAccountBackend({ modelsPath }),
      backends: [],
      packaged: false,
      claudeConfigDir: () => join(dataDir, "claude"),
      rail: "home",
    },
    claude: { access: async () => undefined, keychain: absentKeychain, mayAsk: false },
  });
  vaults.push(own.vault);
  const account = await own.vault.add("openrouter", "api_key", {
    prompt: async () => KEY,
    notify: () => {},
    openExternal: async () => {},
  });
  /** An allowance pass; `demand` is the person's own Recheck allowance. */
  const read = (reason: "interval" | "demand") =>
    own.allowance.reading(async () => ({ snapshot: { providers: [], at: 0 } }) as never)(reason);
  return { stand, api, dataDir, own, vault: own.vault, id: account.id, read };
}

async function failedTurn(
  vault: AccountVault,
  dataDir: string,
  account: { id: string; provider: string; model: string },
  meanwhile?: (session: ModelSession) => Promise<void>,
): Promise<Extract<SessionEvent, { type: "turn_failed" }> | undefined> {
  const session = await createPiSessionFactory({ agentDir: join(dataDir, "agent") }).open({
    machine: "local",
    owner: "limit-session",
    cwd: dataDir,
    binding: {
      backend: "pi",
      accountId: account.id,
      runtime: await vault.runtimeFor(account.id),
    },
    model: { provider: account.provider, id: account.model },
    thinking: { level: "off" },
    instructions: { base: "Synthetic session instruction" },
    builtins: "none",
    tools: [],
    shape: { turns: "rolling", record: { dir: join(dataDir, "sessions") } },
  });
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  try {
    await Promise.all([session.prompt("hello"), meanwhile?.(session)]);
    return events.filter((event) => event.type === "turn_failed").at(-1);
  } finally {
    session.dispose();
    await session.closed();
  }
}

async function openRouterTurn(
  world: Awaited<ReturnType<typeof openRouter>>,
  api: "openai-completions" | "anthropic-messages" = "openai-completions",
  meanwhile?: (session: ModelSession) => Promise<void>,
) {
  const models = (await world.vault.runtimeFor(world.id)).getModels("openrouter");
  const model = models.find((row) => row.api === api && row.baseUrl.startsWith("http://127.0.0.1"));
  if (!model) throw new Error(`No ${api} model reaches the stand-in.`);
  return failedTurn(
    world.vault,
    world.dataDir,
    { id: world.id, provider: "openrouter", model: model.id },
    meanwhile,
  );
}

const LINE: Record<Exclude<OpenRouterRefusalKind, "sign_in">, string> = {
  spending_limit:
    "your spending limit at OpenRouter is used up - work goes on when it resets, or when you raise it",
  refused: "OpenRouter refused this request - it may cost more than your key has left",
  busy: "other requests on your OpenRouter key hold the rest of its spending limit for now",
  credits: "your OpenRouter account has too few credits - add credits at OpenRouter",
  moderation: "the model's content check at OpenRouter refused this request",
  region: "OpenRouter does not offer this model in your region - pick another model",
  permission: "your OpenRouter key may not use this model or setting - check the key at OpenRouter",
};

type Expected = {
  kind: keyof typeof LINE;
  /** The hold's reset; `null` is a hold with none. Absent is no hold. */
  until?: number | null;
  keyReads: number;
};
type Case = [string, OpenRouterAnswer, OpenRouterAnswer, Expected];

const CHAT: Case[] = [
  [
    "the key's own limit",
    spentLimit("openrouter_key_limit", "key_limit"),
    SPENT,
    { kind: "spending_limit", until: RESET_AT, keyReads: 0 },
  ],
  [
    "a guardrail budget",
    spentLimit("openrouter_guardrail_budget", "guardrail"),
    SPENT,
    { kind: "spending_limit", until: RESET_AT, keyReads: 0 },
  ],
  [
    "a workspace budget that never resets",
    spentLimit("openrouter_workspace_budget", "workspace", null),
    SPENT,
    { kind: "spending_limit", until: null, keyReads: 0 },
  ],
  [
    "a 402 for the key's limit, spent",
    KEY_LIMIT_402,
    SPENT,
    { kind: "spending_limit", until: RESET_AT, keyReads: 1 },
  ],
  [
    "a 402 for the key's limit, money left",
    KEY_LIMIT_402,
    MONEY_LEFT,
    { kind: "refused", keyReads: 1 },
  ],
  [
    "a 402 for the key's limit, the key read limited too",
    KEY_LIMIT_402,
    chatRefusal(429, "Too many requests"),
    { kind: "refused", keyReads: 1 },
  ],
  [
    "a 402 for a limit of $0, which free models still answer on",
    KEY_LIMIT_402,
    keyAnswer({ limit: 0, remaining: 0 }, [
      { scope: "key_limit", limit_usd: 0, spend_usd: 0, resets_at: null },
    ]),
    { kind: "refused", keyReads: 1 },
  ],
  [
    "too few credits",
    chatRefusal(402, "Insufficient credits. Add more credits and retry the request.", {
      limit_source: "openrouter_credits",
      remedy_hint: "Add credits.",
    }),
    NO_LIMIT,
    { kind: "credits", keyReads: 0 },
  ],
  [
    "a moderation block",
    chatRefusal(403, "Your input was flagged", {
      reasons: ["violence"],
      flagged_input: "x",
      provider_name: "OpenAI",
      model_slug: "openai/gpt-4o",
    }),
    SPENT,
    { kind: "moderation", keyReads: 0 },
  ],
  [
    "a region block",
    chatRefusal(403, "This model is not available in your region."),
    NO_LIMIT,
    { kind: "region", keyReads: 0 },
  ],
  [
    "a key with no permission",
    chatRefusal(403, "Only management keys can perform this operation"),
    NO_LIMIT,
    { kind: "permission", keyReads: 1 },
  ],
];

const MESSAGES: Case[] = [
  [
    "a 403 on a spent budget past its limit",
    MESSAGES_403,
    keyAnswer({ limit: null, remaining: null }, [budget("workspace", 4.02)]),
    { kind: "spending_limit", until: RESET_AT, keyReads: 1 },
  ],
  [
    "a 403 with two spent limits, held until the later reset",
    MESSAGES_403,
    keyAnswer({ limit: 4, remaining: 0 }, [budget("key_limit", 4), budget("workspace", 4, LATER)]),
    { kind: "spending_limit", until: LATER_AT, keyReads: 1 },
  ],
  ["a 403 with money left", MESSAGES_403, MONEY_LEFT, { kind: "refused", keyReads: 1 }],
  [
    "a 403 whose key read fails",
    MESSAGES_403,
    { status: 503, body: { error: { code: 503, message: "Unavailable" } } },
    { kind: "refused", keyReads: 1 },
  ],
  ["a 402 with no limit on the key", MESSAGES_402, NO_LIMIT, { kind: "credits", keyReads: 1 }],
];

describe.each([
  { api: "openai-completions" as const, cases: CHAT },
  { api: "anthropic-messages" as const, cases: MESSAGES },
])("a turn OpenRouter refused over $api", ({ api, cases }) => {
  it.each(cases)("names %s", async (_what, refusal, key, expected) => {
    const world = await openRouter();
    Object.assign(world.stand, { refusal, key });

    const failed = await openRouterTurn(world, api);

    expect(world.stand.asked).toHaveLength(1);
    expect(world.stand.keyReads).toBe(expected.keyReads);
    expect(failed?.error).toBe(LINE[expected.kind]);
    expect(isAuthFailureMessage(failed?.error ?? "")).toBe(false);
    expect(failed?.cutOff).toEqual(
      expected.until === undefined
        ? undefined
        : {
            class: "no_headroom",
            spendingLimit: true,
            ...(expected.until === null ? {} : { resetsAt: expected.until }),
          },
    );
    // What OpenRouter itself said stays on the record, beside the app's words.
    expect(failed?.serverReason).toContain(
      (refusal.body as { error: { message: string } }).error.message.slice(0, 20),
    );
  });

  it("asks for a sign-in only when the key itself is refused", async () => {
    const world = await openRouter();
    world.stand.refusal = chatRefusal(401, "Invalid credentials");
    const refused = await openRouterTurn(world, api);
    expect(isAuthFailureMessage(refused?.error ?? "")).toBe(true);
    expect(refused?.cutOff).toBeUndefined();
    expect(world.stand.keyReads).toBe(0);

    // A 403 that names nothing, on a key OpenRouter no longer knows.
    world.stand.refusal = MESSAGES_403;
    world.stand.key = REJECTED;
    const unnamed = await openRouterTurn(world, api);
    expect(isAuthFailureMessage(unnamed?.error ?? "")).toBe(true);
    expect(unnamed?.cutOff).toBeUndefined();
  });
});

describe("a key whose other requests hold the rest of its limit", () => {
  const busy = (seconds: number) =>
    chatRefusal(
      402,
      "This request would exceed your available credits given your current in-flight requests.",
      { reason: "in_flight_budget_exhausted", limit_source: "openrouter_in_flight_budget" },
      { "retry-after": String(seconds) },
    );

  it("waits as long as OpenRouter asks, then asks again", async () => {
    const world = await openRouter();
    world.stand.refusal = busy(1);
    world.stand.bills = () => world.stand.asked.length === 0;
    expect(await openRouterTurn(world)).toBeUndefined();
    expect(world.stand.asked.map((request) => request.refused)).toEqual([true, false]);
    const [first, second] = world.stand.asked.map((request) => request.at);
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(990);
  });

  it("says so at once when OpenRouter asks for longer than a turn may wait", async () => {
    const world = await openRouter();
    world.stand.refusal = busy(600);
    const failed = await openRouterTurn(world);
    expect(failed?.error).toBe(LINE.busy);
    expect(failed?.cutOff).toBeUndefined();
    expect(world.stand.asked).toHaveLength(1);
  });

  it("stops waiting when the turn is stopped", async () => {
    const world = await openRouter();
    world.stand.refusal = busy(60);
    await openRouterTurn(world, "openai-completions", async (session) => {
      await vi.waitFor(() => expect(world.stand.asked).toHaveLength(1), { timeout: 4_000 });
      await session.abort();
    });
    expect(world.stand.asked).toHaveLength(1);
    expect(world.vault.cutOff(world.id)).toBeUndefined();
  });
});

describe("a custom connection at openrouter.ai", () => {
  async function connection(host = "openrouter.ai") {
    const world = await openRouter();
    const baseUrl = `http://${host}:${world.stand.port}/api/v1`;
    const draft = world.vault.customPrepare(input(baseUrl));
    await world.vault.customCheck(draft.draftId ?? "", "operator-model");
    const account = await world.vault.customSave(draft.draftId ?? "", false);
    world.stand.asked.length = 0;
    return {
      ...world,
      id: account.id,
      turn: () =>
        failedTurn(world.vault, world.dataDir, {
          id: account.id,
          provider: account.providerId,
          model: "operator-model",
        }),
    };
  }

  it.each([
    [
      "a spent limit it names",
      spentLimit("openrouter_key_limit", "key_limit"),
      SPENT,
      { kind: "spending_limit", until: RESET_AT, keyReads: 0 },
    ],
    [
      "a refusal the key read explains",
      KEY_LIMIT_402,
      SPENT,
      { kind: "spending_limit", until: RESET_AT, keyReads: 1 },
    ],
    ["money left", KEY_LIMIT_402, MONEY_LEFT, { kind: "refused", keyReads: 1 }],
  ] as Case[])("names %s", async (_what, refusal, key, expected) => {
    const world = await connection();
    Object.assign(world.stand, { refusal, key });
    const failed = await world.turn();
    expect(world.stand.keyReads).toBe(expected.keyReads);
    expect(failed?.error).toBe(LINE[expected.kind]);
    expect(failed?.cutOff).toEqual(
      expected.until
        ? { class: "no_headroom", spendingLimit: true, resetsAt: expected.until }
        : undefined,
    );
  });

  it("leaves another address's own 403 as it was", async () => {
    const world = await connection("127.0.0.1");
    Object.assign(world.stand, {
      refusal: spentLimit("openrouter_key_limit", "key_limit"),
      key: SPENT,
    });
    const failed = await world.turn();
    expect(failed?.error).toBe("The server refused access. Check the account's permission.");
    expect(failed?.cutOff).toBeUndefined();
    expect(world.stand.keyReads).toBe(0);
  });

  it("keeps the sign-in words for a refused key", async () => {
    const world = await connection();
    Object.assign(world.stand, { refusal: MESSAGES_403, key: REJECTED });
    const failed = await world.turn();
    expect(failed?.cutOff).toBeUndefined();
    expect(failed?.error).toBe("The server rejected the key. Review or replace it.");
  });

  it("ends its hold when the key shows money left", async () => {
    const world = await connection();
    world.vault.noteCutOff(world.id, { class: "no_headroom", spendingLimit: true });
    world.stand.key = MONEY_LEFT;
    await world.read("demand");
    expect(world.vault.cutOff(world.id)).toBeUndefined();
  });
});

describe("the hold on an account whose limit is spent", () => {
  const spentNow = { class: "no_headroom", spendingLimit: true } as const;

  it.each([
    ["money left, such as a limit raised at OpenRouter", MONEY_LEFT, undefined],
    ["no limit any more", NO_LIMIT, undefined],
    ["the limit still spent, with its reset", SPENT, { ...spentNow, resetsAt: RESET_AT }],
    ["a busy key read", chatRefusal(429, "Too many requests"), spentNow],
    ["an unknown shape", { status: 200, body: { ok: true } }, spentNow],
  ])("follows a key read that shows %s", async (_what, key, after) => {
    const world = await openRouter();
    world.vault.noteCutOff(world.id, spentNow);
    world.stand.key = key;
    await world.read("demand");
    const held = world.vault.cutOff(world.id);
    if (after) expect(held).toMatchObject(after);
    else expect(held).toBeUndefined();
  });

  // INF-24110: only a 401 asks for a sign-in, and it is never taken for the spent limit.
  it("gives way to a key OpenRouter refuses while it stands", async () => {
    const world = await openRouter();
    world.vault.noteCutOff(world.id, spentNow);
    world.vault.noteCutOff(world.id, { class: "signed_out" });
    expect(world.vault.withheldReason(world.id)).toBe("signed_out");
  });

  it("asks a key only while it is held, and on its own no more than once a minute", async () => {
    const world = await openRouter();
    await world.read("demand");
    expect(world.stand.keyReads).toBe(0);
    world.vault.noteCutOff(world.id, spentNow);
    world.stand.key = SPENT;
    await world.read("interval");
    await world.read("interval");
    expect(world.stand.keyReads).toBe(1);
    await world.read("demand");
    expect(world.stand.keyReads).toBe(2);
  });
});

it.each([
  ["a spent limit", spentLimit("openrouter_key_limit", "key_limit"), SPENT, "no-credit", RESET_AT],
  ["a refused key", MESSAGES_403, REJECTED, "unauthorized", undefined],
  [
    "a request it may not make",
    chatRefusal(403, "Only management keys can perform this operation"),
    NO_LIMIT,
    "provider",
    undefined,
  ],
] as const)(
  "answers a decision model's %s for what it is",
  async (_what, refusal, key, reason, held) => {
    const world = await openRouter();
    Object.assign(world.stand, { refusal, key });
    const model = new ProviderDecisionModel({
      provider: "openrouter",
      model: "typesafe/jev-1.13",
      selectAccount: () => world.id,
      runtimeFor: (accountId) => world.vault.runtimeFor(accountId),
      onRefused: (accountId, status, body) =>
        world.vault.spendingLimits.refused(accountId, status, body),
      baseUrl: world.api,
    });
    const run = await model.decide(
      { purpose: "kind" },
      { facts: { title: "fix the footer" } },
      {
        kind: {
          type: "choice",
          instructions: "Which kind?",
          criteria: { fix: "fix", chore: "chore" },
          abstain: "unclear",
          version: "test",
        },
      },
      new AbortController().signal,
    );
    expect(world.stand.asked).toHaveLength(1);
    expect(run.answers.kind).toMatchObject({ outcome: "failed", reason });
    expect(world.vault.cutOff(world.id)?.resetsAt).toBe(held);
  },
);

// The connection's refusal shows its status alone, so its meaning comes from the key.
it.each([
  ["a spent limit", SPENT, "limited", RESET_AT],
  ["a refused key", REJECTED, "sign-in", undefined],
  ["money left", MONEY_LEFT, "network", undefined],
] as const)("answers a live voice's 403 on %s for what it is", async (_what, key, reason, held) => {
  const world = await openRouter();
  world.stand.key = key;
  const voice = new VoiceStandIn();
  const none = () => Promise.reject(new Error("not in this test"));
  try {
    const url = await voice.start();
    voice.refuseWith = 403;
    const models = new LiveVoiceModels({
      settings: new SettingsStore(openInMemoryDatabase()),
      keys: {
        has: () => false,
        available: () => true,
        set: async () => {},
        remove: async () => {},
        models: async () => ({ ok: false, why: "no-key" }),
        token: async () => ({ ok: false, why: "no-key" }),
      },
      grokAccounts: () => [],
      bindGrok: none,
      bedrock: { accounts: () => [], place: none, connect: () => none },
      openAi: { accounts: () => [], socket: none },
      openRouter: {
        accounts: () => [{ id: world.id, enabled: true, kind: "api_key" }],
        key: async () => KEY,
        url,
        refused: (accountId, status) => world.vault.spendingLimits.refused(accountId, status),
      },
      geminiUrl: "http://127.0.0.1:9",
      recordUsage: () => {},
      testCallMs: 4_000,
    });
    await models.refresh();
    const view = await models.set({
      pick: { source: "openrouter", model: "x-ai/grok-voice" },
      approve: LIVE_VOICE_APPROVAL_VERSION,
    });
    expect(view.check).toEqual({ outcome: "unreachable", reason });
    expect(world.stand.keyReads).toBe(1);
    expect(world.vault.cutOff(world.id)?.resetsAt).toBe(held);
  } finally {
    await voice.stop();
  }
});
