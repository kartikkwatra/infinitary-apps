import { offeringKey } from "@shared/modelSlots";
import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it } from "vitest";
import type { QuotaService } from "../quota/quotaService";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { type AccountModels, ModelSlots } from "./modelSlots";
import { Router } from "./router";

/**
 * The captain's choice for the levels (docs/routing.md, "The fallback"), as
 * one rule: once a person has changed a level themselves, a model in no level
 * is never picked on its own, and work waits while none of theirs is
 * available; a model the work names still runs, and while it is gone its
 * stand-in is only ever one of theirs; and a person who never changed a level
 * always gets an available model.
 *
 * A bounded check on the real `ModelSlots` and `Router`: four offerings, each
 * in no level, in Normal or in High, each account available or gone, work
 * asking for either level, and naming no model or any of the four; and again
 * with three, one of them from the person's own models.json, which routing
 * never chooses and this computer's runtime serves by name.
 */

/** Three with a starting level and one, as an API key serves, with none. */
const OFFERINGS = [
  { provider: "openai-codex", id: "gpt-6.1-sol" },
  { provider: "xai", id: "grok-4.7" },
  { provider: "anthropic-claude", id: "claude-sonnet-5-5" },
  { provider: "openrouter", id: "~anthropic/claude-sonnet-latest" },
];
const LOCAL = { provider: "local-lab", id: "llama-9" };
const WITH_LOCAL = [
  { provider: "anthropic-claude", id: "claude-sonnet-5-5" },
  { provider: "openrouter", id: "~anthropic/claude-sonnet-latest" },
  LOCAL,
];
const LEVELS = ["low", "medium", "high", "premium"] as const;
const PLACED_AT = [undefined, "medium", "high"] as const;
const ASKS = ["medium", "high"] as const;

/** Every list of one pick per offering. */
function* picks<T>(options: readonly T[], length: number): Generator<T[]> {
  if (length === 0) yield [];
  else for (const rest of picks(options, length - 1)) for (const o of options) yield [...rest, o];
}

function home(offerings = OFFERINGS) {
  const accounts: AccountModels[] = offerings.map((model) => ({
    accountId: `acct-${model.provider}`,
    accountLabel: "personal",
    providerId: model.provider,
    models: [model],
  }));
  const keys = offerings.map(offeringKey);
  const db = openInMemoryDatabase();
  const settings = new SettingsStore(db);
  const slots = new ModelSlots({
    settings,
    accounts: () => accounts,
    quotaModels: () => undefined,
  });
  slots.reconcile();
  let on: boolean[] = [];
  const router = new Router({
    decisions: new DecisionStore(db),
    settings,
    quota: { latestModels: () => undefined, latest: () => undefined } as unknown as QuotaService,
    availableModels: () => offerings.filter((_, index) => on[index]),
    slots,
  });
  /** Every availability, ask and name over the levels as they stand. */
  const each = (
    check: (row: {
      on: boolean[];
      named: number | undefined;
      choice: string | undefined;
      /** The models.json model it opens on, with no choice. */
      runtime: string | undefined;
      /** The level it is served from. */
      served: string;
      /** Nothing at all may take it. */
      stops: boolean;
      waits: boolean;
      label: string;
    }) => void,
  ) => {
    for (const available of picks([true, false], offerings.length))
      for (const intelligence of ASKS)
        for (const named of [undefined, ...keys.keys()]) {
          on = available;
          const shape: WorkShape = {
            kind: "implement",
            kind_source: "ask",
            intelligence,
            ...(named === undefined ? {} : { override_model_id: keys[named] }),
          };
          const result = router.preview("Tidy the header", shape, {
            placed: { work: [], samples: [], charges: {} },
          }).result;
          check({
            on: available,
            named,
            choice: result.choice && offeringKey(result.choice),
            runtime: result.runtimeModel && offeringKey(result.runtimeModel),
            served: result.servedBucket ?? result.bucket,
            stops: result.ownLevels === true,
            waits: result.levelsWait === true,
            label: JSON.stringify({ available, intelligence, named }),
          });
        }
  };
  /** Every placement, moved as the board moves it, so a level that ends where it began was still changed. */
  function* placements() {
    for (const placed of picks(PLACED_AT, offerings.length)) {
      for (const [index, level] of placed.entries()) {
        const key = keys[index] as string;
        for (const at of LEVELS) slots.setSlotMembership(key, at, true);
        for (const at of LEVELS) if (at !== level) slots.setSlotMembership(key, at, false);
      }
      yield placed;
    }
  }
  return { keys, each, placements };
}

describe("a person's own levels, across every bounded case", () => {
  it("never picks a model in no level, waits while none of theirs is available, and runs a named one", () => {
    const { keys, each, placements } = home();
    let waited = 0;
    let ran = 0;
    for (const placed of placements()) {
      each(({ on, named, choice, waits, label }) => {
        const at = `${JSON.stringify(placed)} ${label}`;
        const theirs = keys.filter((_, index) => placed[index] && on[index]);
        if (named !== undefined) {
          expect(on[named] ? [keys[named]] : [...theirs, undefined], at).toContain(choice);
          expect(waits, at).toBe(false);
          return;
        }
        expect(waits, at).toBe(theirs.length === 0);
        if (theirs.length > 0) expect(theirs, at).toContain(choice);
        else expect(choice, at).toBeUndefined();
        if (waits) waited++;
        else ran++;
      });
    }
    // 81 placements x 16 availabilities x 2 asks, with no model named.
    expect(waited + ran).toBe(2592);
    // Each offering is unplaced or gone in 4 of its 6 combinations: 4^4 x 2 asks.
    expect(waited).toBe(512);
  });

  it("opens on a models.json model of theirs, at its own level, only when no other of theirs can take it, and stops with none", () => {
    const { keys, each, placements } = home(WITH_LOCAL);
    const local = offeringKey(LOCAL);
    let opened = 0;
    for (const placed of placements())
      each(({ on, named, choice, runtime, served, stops, label }) => {
        if (named !== undefined) return;
        const at = `${JSON.stringify(placed)} ${label}`;
        const theirs = keys.filter((_, index) => placed[index] && on[index]);
        const signedIn = theirs.filter((key) => key !== local);
        expect(signedIn.length > 0 ? signedIn : [undefined], at).toContain(choice);
        expect(runtime, at).toBe(theirs.length === 1 && theirs[0] === local ? local : undefined);
        expect(stops, at).toBe(theirs.length === 0);
        if (!runtime) return;
        opened++;
        expect(served, at).toBe(placed[keys.indexOf(local)]);
      });
    // The local one placed and served in 2 of its 6 combinations, the other two in 4 each, x 2 asks.
    expect(opened).toBe(64);
  });

  it("always finds a person who never changed a level an available model", () => {
    const { keys, each } = home();
    each(({ on, named, choice, waits, label }) => {
      expect(waits, label).toBe(false);
      const available = keys.filter((_, index) => on[index]);
      if (named !== undefined && on[named]) expect(choice, label).toBe(keys[named]);
      else if (available.length > 0) expect(available, label).toContain(choice);
      else expect(choice, label).toBeUndefined();
    });
  });
});
