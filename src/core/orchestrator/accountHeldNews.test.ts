import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wordSaid } from "@shared/i18n/said";
import type { OfferDecline } from "@shared/offerAnswers";
import type { QuotaProviderView, QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it } from "vitest";
import { CreditsCards } from "../quota/creditsCards";
import { parseCodexUsage } from "../quota/providers/codex";
import { sayAccountHeld } from "./accountHeldNews";
import { creditsOfferCardId } from "./hostCards";
import { OfferAnswers } from "./offerAnswers";

/**
 * The run-out card and the feed line come up when an account begins to hold
 * its crew work, not when other work asks for it (outside issues #2612 and
 * #2372; docs/quota.md, "An account that takes no turn"). The reading is a
 * whole Codex answer with credits (`tests/fixtures/quota-credits`), its
 * weekly allowance used up, on both of the person's Codex accounts.
 */

const NOW = Date.parse("2026-11-13T21:00:00Z");
const body = JSON.parse(
  readFileSync(
    join(__dirname, "../../../tests/fixtures/quota-credits/codex-usage-credits.json"),
    "utf8",
  ),
) as { rate_limit: { primary_window: object } };

function spentRow(accountId: string, accountLabel: string): QuotaProviderView {
  const { rate_limit } = body;
  const { windows, credits } = parseCodexUsage(
    {
      ...body,
      rate_limit: {
        ...rate_limit,
        primary_window: { ...rate_limit.primary_window, used_percent: 100 },
      },
    },
    NOW,
  );
  return {
    provider: "codex",
    label: "Codex",
    accountId,
    accountLabel,
    status: "ok",
    stale: false,
    windows,
    ...(credits ? { credits } : {}),
  };
}

const ACCOUNTS = [
  { id: "acct-work", label: "Work", providerId: "openai-codex" },
  { id: "acct-home", label: "Home", providerId: "openai-codex" },
];

function home() {
  const snapshot = {
    generatedAt: new Date(NOW).toISOString(),
    fetchedAt: NOW,
    providers: ACCOUNTS.map((account) => spentRow(account.id, account.label)),
  } as QuotaSnapshotView;
  let declines: OfferDecline[] = [];
  const answers = new OfferAnswers(
    { getOfferDeclines: () => declines, setOfferDeclines: (next) => (declines = [...next]) },
    () => NOW,
  );
  const raised: string[] = [];
  const lines: (string | undefined)[] = [];
  const cards = new CreditsCards({
    at: () => {
      throw new Error("no switch is turned here");
    },
    onHere: () => false,
    latest: () => snapshot,
    noteHere: () => [],
    computers: {
      lastSaid: () => null,
      placeOf: () => undefined,
      takesLearnedCredits: () => true,
      canUseSavedReset: () => false,
    },
    cards: { raiseHostCard: (card) => raised.push(card.id), withdrawHostCard: () => {} },
    offerAnswers: answers,
    note: () => {},
    now: () => NOW,
  });
  const say = sayAccountHeld({
    accountsOf: (deviceId) => (deviceId === null ? ACCOUNTS : ACCOUNTS.slice(0, 1)),
    onSpentAt: (providers, deviceId, accountId) => cards.spentAt(providers, deviceId, accountId),
    modelName: ({ provider, id }) =>
      provider === "openai-codex" && id === "gpt-6.3-astra" ? "GPT-6.3 Astra" : id,
    say: (fact) => lines.push(wordSaid(fact)),
  });
  return { say, raised, lines, answers };
}

const spent = { class: "no_headroom", since: NOW } as const;

describe("an account that begins to hold its crew work", () => {
  it("raises that account's run-out card alone, and one feed line naming it", () => {
    const h = home();
    h.say({ account: "acct-work", provider: "Codex", hold: spent, unrefused: true });
    expect(h.raised).toEqual([creditsOfferCardId("acct-work")]);
    expect(h.lines).toEqual(["Crew work on Codex · Work is waiting for its allowance to reset."]);
  });

  it("raises no card the person answered with Keep waiting, and still says the line", () => {
    const h = home();
    h.answers.record("credits", "acct-work", ["keep-going"]);
    h.say({ account: "acct-work", provider: "Codex", hold: spent, unrefused: true });
    expect(h.raised).toEqual([]);
    expect(h.lines).toHaveLength(1);
  });

  it("offers nothing for a pause or for one model's limit, and says which it is", () => {
    const h = home();
    h.say({
      account: "acct-work",
      provider: "Codex",
      hold: { class: "paused", since: NOW },
      unrefused: true,
    });
    h.say({
      account: "acct-home",
      provider: "Codex",
      hold: { ...spent, model: "gpt-6.3-astra", limit: "astra" },
      unrefused: true,
    });
    h.say({
      account: "acct-work@mini",
      provider: "Codex on Mac mini",
      hold: spent,
      unrefused: true,
    });
    expect(h.raised).toEqual([]);
    expect(h.lines).toEqual([
      "Crew work on Codex · Work is waiting while the account is paused.",
      "Crew work on Codex · Home that needs GPT-6.3 Astra is waiting for that allowance to reset.",
      "Crew work on Codex on Mac mini is waiting for its allowance to reset.",
    ]);
  });

  // Outside issue #3155: the line must say it is the person's own budget, and which.
  it("names a spent budget and its amount, and offers no credits for it", () => {
    const h = home();
    h.say({
      account: "acct-work",
      provider: "OpenRouter",
      hold: { ...spent, budget: { usd: 4, period: "day" } },
      unrefused: true,
    });
    expect(h.raised).toEqual([]);
    expect(h.lines).toEqual([
      "Crew work on OpenRouter · Work is waiting: its budget of $4 a day is spent. It goes on when the budget resets or once you raise it in Settings.",
    ]);
  });

  it("says no line for a refusal, whose failed turn already said so, and still offers the way on", () => {
    const h = home();
    h.say({ account: "acct-work", provider: "Codex", hold: spent, unrefused: false });
    expect(h.raised).toEqual([creditsOfferCardId("acct-work")]);
    expect(h.lines).toEqual([]);
  });
});
