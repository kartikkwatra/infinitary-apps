/**
 * What a spent limit at OpenRouter may be called, and how long it holds the
 * account (docs/quota.md, "A limit set at OpenRouter"). The rules, in plain
 * words, from the person's ask and OpenRouter's documentation:
 *
 * 1. A spent limit is never called a sign-in failure, and a 401 is never
 *    called a spent limit. An account is held only when a limit above $0 is
 *    named as spent or the key's own answer shows one spent.
 * 2. The hold takes its reset from the spent limit itself: the one the refusal
 *    names, or the spent budget on the key where the refusal names none.
 * 3. The hold stands exactly until its reset, or until the key's own answer
 *    shows money left; one with no reset waits for that answer alone. While a
 *    hold the person's own budget set stands, a refusal does not rename it.
 *
 * A bounded check on the real classifier, failure words, account record and
 * key pass: every refusal the documented fields can make beside every answer
 * the key can give, then every order of up to four events on a held account.
 * The key's answer and the stored key's health are stand-ins in the second;
 * each expected answer is worked out from the events, never from the code.
 */
import { join } from "node:path";
import {
  isAuthFailureMessage,
  type OpenRouterKeyAnswer,
  openRouterKeyReading,
} from "@shared/authFailure";
import { expect, it, vi } from "vitest";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
} from "../../../tests/e2e/accountFixtures";
import {
  chatRefusal,
  keyAnswer,
  messagesRefusal,
  type OpenRouterAnswer,
} from "../../../tests/helpers/openRouterStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createOwnAccounts } from "../accounts/ownAccounts";
import { absentKeychain } from "../host";
import { servedStartersFile } from "../models/servedStarters";
import {
  openRouterCutOff,
  openRouterFacts,
  openRouterFailure,
  openRouterRefusalOf,
} from "./openRouterRefusal";
import { PiAccountBackend } from "./piAccountBackend";

const SOONER = "2099-01-02T00:00:00.000Z";
const LATER = "2099-01-05T00:00:00.000Z";

const STATUSES = [400, 401, 402, 403, 404, 429, 500, 503];
const LIMITS = [
  "openrouter_key_limit",
  "openrouter_guardrail_budget",
  "openrouter_workspace_budget",
];
const SOURCES = [
  undefined,
  ...LIMITS,
  "openrouter_in_flight_budget",
  "openrouter_credits",
  "openrouter_not_documented",
];
const LIMIT_USD = [undefined, 0, 4];
const RESETS = [undefined, null, SOONER];

type KeySays = { name: string; answer: OpenRouterAnswer | "no answer" };
const KEY_SAYS: KeySays[] = [
  { name: "refused", answer: { status: 401, body: {} } },
  { name: "busy", answer: { status: 429, body: {} } },
  { name: "down", answer: { status: 503, body: {} } },
  { name: "no answer", answer: "no answer" },
  { name: "unknown shape", answer: { status: 200, body: { data: { limit: 4 } } } },
  { name: "no limit", answer: keyAnswer({ limit: null, remaining: null }) },
  ...[4, 0.01, 0, -0.5].flatMap((left) =>
    [null, SOONER].map((resets_at) => ({
      name: `$${left} left, reset ${resets_at}`,
      answer: keyAnswer({ limit: 4, remaining: Math.max(0, left) }, [
        { scope: "key_limit", limit_usd: 4, spend_usd: 4 - left, resets_at },
      ]),
    })),
  ),
  {
    name: "a limit of $0",
    answer: keyAnswer({ limit: 0, remaining: 0 }, [
      { scope: "key_limit", limit_usd: 0, spend_usd: 0, resets_at: null },
    ]),
  },
  {
    name: "a budget spent past its limit beside a key limit with money left",
    answer: keyAnswer({ limit: 4, remaining: 2 }, [
      { scope: "key_limit", limit_usd: 4, spend_usd: 2, resets_at: SOONER },
      { scope: "workspace", limit_usd: 50, spend_usd: 52, resets_at: LATER },
    ]),
  },
];

/** The keys above that show a spent limit above $0, by the figures given. */
const SHOWS_SPENT = /^\$(0|-0\.5) left|past its limit/;

/** When the spent limit a key above shows resets, by the dates given. */
const shownReset = (name: string) =>
  name.includes("past its limit") ? LATER : name.endsWith(SOONER) ? SOONER : undefined;

const answerOf = ({ answer }: KeySays): OpenRouterKeyAnswer => {
  if (answer === "no answer") return "unread";
  if (answer.status === 401) return "rejected";
  return (answer.status === 200 && openRouterKeyReading(answer.body)) || "unread";
};

it("never calls a spent limit a sign-in failure or a 401 a spent limit, over every refusal and key answer", async () => {
  let cases = 0;
  const refusals = STATUSES.flatMap((status) => [
    ...SOURCES.flatMap((limit_source) =>
      LIMIT_USD.flatMap((limit_usd) =>
        RESETS.map((resets_at) => ({
          status,
          limit_source,
          limit_usd,
          resets_at,
          body: chatRefusal(status, "Refused", { limit_source, limit_usd, resets_at }).body,
        })),
      ),
    ),
    {
      status,
      limit_source: undefined,
      limit_usd: undefined,
      resets_at: undefined,
      body: messagesRefusal(status, "permission_error", "permission_denied", "Refused").body,
    },
    {
      status,
      limit_source: undefined,
      limit_usd: undefined,
      resets_at: undefined,
      body: "<html>Bad gateway</html>",
    },
  ]);
  for (const { status, limit_source, limit_usd, resets_at, body } of refusals) {
    for (const key of KEY_SAYS) {
      cases += 1;
      const what = JSON.stringify({ status, limit_source, limit_usd, resets_at, key: key.name });
      let reads = 0;
      const refusal = await openRouterRefusalOf(status, body, async () => {
        reads += 1;
        return answerOf(key);
      });
      const failure = refusal && openRouterFailure(refusal, "Refused");
      const signIn = isAuthFailureMessage(failure?.errorMessage ?? "");
      const cutOff = failure && openRouterFacts(failure as never)?.cutOff;
      expect(cutOff, what).toEqual(openRouterCutOff(refusal));

      expect(reads, what).toBeLessThanOrEqual(1);
      // Only a 401 asks for a sign-in: the refusal's own, or the key read's.
      expect(signIn, what).toBe(status === 401 || (reads === 1 && key.name === "refused"));
      expect(signIn && cutOff !== undefined, what).toBe(false);

      const named = limit_source !== undefined && LIMITS.includes(limit_source) && limit_usd !== 0;
      const shown = reads === 1 && SHOWS_SPENT.test(key.name);
      // A 402 for the key's limit is also given to one request too large for what is left.
      const settledByName = named && !(status === 402 && limit_source === "openrouter_key_limit");
      if (cutOff) expect(settledByName || shown, what).toBe(true);
      if ((status === 402 || status === 403) && limit_source === undefined)
        expect(cutOff !== undefined, what).toBe(SHOWS_SPENT.test(key.name));
      if ((status === 402 || status === 403) && settledByName && key.name !== "refused")
        expect(cutOff, what).toBeDefined();
      // The reset is the spent limit's own: the refusal's where it names the
      // limit and says when, the spent budget's on the key otherwise.
      const reset = (named && resets_at) || (shown ? shownReset(key.name) : undefined);
      expect(cutOff?.resetsAt, what).toBe(cutOff && reset ? Date.parse(reset) : undefined);
    }
  }
  expect(cases).toBe(8 * (7 * 3 * 3 + 2) * 16);
});

const HOUR = 60 * 60_000;
const ACCOUNT = "acct_openrouter";
const EVENTS = [
  "refused, resets in 2 hours",
  "refused, no reset",
  "key shows money left",
  "key shows it spent, resets in 5 hours",
  "key not read",
  "three hours pass",
  "an allowance reading with room",
  "Infinitary's own budget spent",
  "the app restarts",
] as const;
type Event = (typeof EVENTS)[number];

function* orders(length: number): Generator<Event[]> {
  if (length === 0) return yield [];
  for (const rest of orders(length - 1)) for (const event of EVENTS) yield [...rest, event];
}

it("holds the account exactly until the reset or a key read that shows money left, over every order of four events", async () => {
  const dataDir = scratchDir("openrouter-hold-");
  seedAccountStore(dataDir, "openrouter", ACCOUNT);
  seedAccountAuth(dataDir, "openrouter", ACCOUNT, {
    openrouter: { type: "api_key", key: "sk-or-v1-0000000000000000" },
  });
  seedAccountRegistry(dataDir, [
    {
      id: ACCOUNT,
      providerId: "openrouter",
      kind: "api_key",
      label: "OpenRouter",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
  ]);
  let now = Date.parse("2026-12-01T00:00:00Z");
  let key: OpenRouterKeyAnswer = "unread";
  const open = () => {
    const own = createOwnAccounts({
      paths: { accountsDir: join(dataDir, "accounts") },
      servedStarters: {
        store: () => servedStartersFile(join(dataDir, "served-starters.json")),
        url: undefined,
        starters: false,
      },
      store: {
        pi: new PiAccountBackend(),
        backends: [],
        packaged: false,
        claudeConfigDir: () => join(dataDir, "claude"),
        rail: "home",
      },
      claude: { access: async () => undefined, keychain: absentKeychain, mayAsk: false },
      now: () => now,
    });
    vi.spyOn(own.vault.spendingLimits, "key").mockImplementation(async () => key);
    // A hold starts a read of the stored key that nothing here waits for. It
    // builds the account's whole runtime, seconds of work over every order.
    vi.spyOn(own.vault, "health").mockResolvedValue({ state: "healthy", authType: "api_key" });
    return own;
  };
  let own = open();
  const readKey = async (answer: OpenRouterKeyAnswer) => {
    key = answer;
    await own.allowance.reading(async () => ({ snapshot: undefined }) as never)("demand");
  };
  const refused = (resetsAt?: number) =>
    own.vault.noteCutOff(ACCOUNT, {
      class: "no_headroom",
      spendingLimit: true,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });

  let checked = 0;
  for (let length = 1; length <= 4; length++) {
    for (const order of orders(length)) {
      // Only the last event is new: the orders one shorter checked the rest.
      let expected: { resetsAt?: number } | undefined;
      // A hold Infinitary's own budget set takes no other name until its period ends.
      let budgetUntil = 0;
      for (const event of order) {
        if (event === "refused, resets in 2 hours") {
          if (budgetUntil <= now) expected = { resetsAt: now + 2 * HOUR };
          refused(now + 2 * HOUR);
        } else if (event === "refused, no reset") {
          if (budgetUntil <= now) expected = {};
          refused();
        } else if (event === "key shows money left") {
          expected = undefined;
          await readKey({ limited: true, spent: false });
        } else if (event === "key shows it spent, resets in 5 hours") {
          if (expected) expected = { resetsAt: now + 5 * HOUR };
          await readKey({ limited: true, spent: true, resetsAt: now + 5 * HOUR });
        } else if (event === "key not read") {
          await readKey("unread");
        } else if (event === "three hours pass") {
          now += 3 * HOUR;
          if (expected?.resetsAt !== undefined && expected.resetsAt <= now) expected = undefined;
        } else if (event === "an allowance reading with room") {
          own.vault.noteReading(ACCOUNT, 100);
        } else if (event === "Infinitary's own budget spent") {
          if (!expected && budgetUntil <= now) budgetUntil = now + HOUR;
          own.vault.noteCutOff(ACCOUNT, {
            class: "no_headroom",
            resetsAt: now + HOUR,
            budget: { usd: 4, period: "day" },
          });
        } else own = open();
      }
      const held = own.vault.cutOff(ACCOUNT);
      expect(
        held?.spendingLimit ? { resetsAt: held.resetsAt } : undefined,
        order.join(", then "),
      ).toEqual(expected && { resetsAt: expected.resetsAt });
      expect(own.vault.withheldReason(ACCOUNT)).not.toBe("signed_out");
      checked += 1;
      // Back to an account nothing holds.
      now += 10 * HOUR;
      own.vault.spendingLimits.end(ACCOUNT);
      expect(own.vault.cutOff(ACCOUNT)).toBeUndefined();
    }
  }
  expect(checked).toBe(9 + 9 ** 2 + 9 ** 3 + 9 ** 4);
}, 60_000);
