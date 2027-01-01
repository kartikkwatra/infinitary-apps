import { describe, expect, it } from "vitest";
import { ModelSlots } from "../routing/modelSlots";
import { openInMemoryDatabase } from "./db";
import { migration as ownLevels } from "./migration-steps/own-levels";
import { MIGRATIONS } from "./migrations";
import { SettingsStore } from "./settingsStore";

/**
 * The captain's choice for the levels ("People who never placed a model keep
 * today's behavior"), for a record saved before the app kept who set them:
 * marked as the person's own only where nothing else could have written it.
 */
const SOL = "openai-codex/gpt-6.1-sol";
const TERRA = "openai-codex/gpt-6.1-terra";
const GROK = "xai/grok-4.7";
const SONNET = "openrouter/~anthropic/claude-sonnet-latest";

function migrated(
  state: { assignments: Record<string, string[]>; seen?: string[]; own?: boolean },
  beside: Record<string, unknown> = {},
) {
  const db = openInMemoryDatabase();
  const save = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
  const seen = state.seen ?? Object.keys(state.assignments);
  save.run("model-slots", JSON.stringify({ version: 1, ...state, seen }));
  for (const [key, value] of Object.entries(beside)) save.run(key, JSON.stringify(value));
  if (typeof ownLevels === "string") throw new Error("The step maps rows, so it is a function");
  ownLevels(db, false);
  return new SettingsStore(db);
}

describe("marking the levels a person set before the app kept that", () => {
  it("runs with the other steps", () => {
    expect(MIGRATIONS).toContain(ownLevels);
  });

  it.each([
    ["a model at a level its starting list never gave it", { assignments: { [SOL]: ["low"] } }],
    ["a model no starting list holds", { assignments: { [SONNET]: ["medium"] } }],
    [
      "a provider with every starting model taken out",
      { assignments: { [SOL]: ["high"] }, seen: [SOL, TERRA, GROK] },
    ],
  ])("marks %s", (_, state) => {
    const settings = migrated(state);
    expect(settings.getModelSlots()).toMatchObject({ ...state, own: true });
    // What the person placed is gone, so routing waits instead of taking Grok.
    const slots = new ModelSlots({ settings, accounts: () => [], quotaModels: () => undefined });
    expect(slots.routable([{ provider: "xai", id: "grok-4.7" }]).rung).toBe("waiting");
  });

  it.each([
    [
      "the starting levels as they came",
      { assignments: { [SOL]: ["high"], [TERRA]: ["medium"] } },
      {},
    ],
    ["a record with nothing seen yet", { assignments: {}, seen: [] }, {}],
    [
      "a level a served starting list gave",
      { assignments: { "xai/grok-5": ["high"] } },
      { "served-starters": { starters: { xai: { "grok-5": ["high"] } } } },
    ],
    [
      "a level carried over from before anyone could set one",
      { assignments: { [SONNET]: ["medium"] } },
      { "model-activation": { accounts: { "acct-or": { known: [SONNET] } } } },
    ],
  ])("leaves %s unmarked", (_, state, beside) => {
    const saved = migrated(state, beside).getModelSlots();
    expect(saved.own).toBeUndefined();
    expect(saved.assignments).toEqual(state.assignments);
  });
});
