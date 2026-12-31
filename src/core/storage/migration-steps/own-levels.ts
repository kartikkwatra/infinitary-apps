import type { AppDatabase } from "../db";
import { frozenNames } from "../migrateModelSlots";
import type { Migration } from "../migration";

/**
 * Every level a starting list ever gave a current model, shipped or served,
 * as of this step: provider, then model id. Frozen, so it never reads today's
 * starter map, which goes on moving.
 */
const STARTED_AT: Record<string, Record<string, string[]>> = {
  "openai-codex": {
    "gpt-6-astra": ["premium"],
    "gpt-6.2-astra": ["premium"],
    "gpt-6.2-sol": ["high"],
    "gpt-6.1-sol": ["high", "medium"],
    "gpt-6.1-terra": ["medium"],
    "gpt-6-luna": ["low"],
  },
  xai: { "grok-4.7": ["medium"] },
  "anthropic-claude": {
    "claude-fable-5-1": ["premium"],
    "claude-fable-5-2": ["premium"],
    "claude-opus-5-5": ["high"],
    "claude-sonnet-5-5": ["medium"],
    "claude-haiku-5-5": ["low"],
  },
  "amazon-bedrock": {
    "global.anthropic.claude-fable-5-1": ["premium"],
    "global.anthropic.claude-opus-5-5": ["high"],
    "global.anthropic.claude-sonnet-5-5": ["medium"],
    "global.anthropic.claude-haiku-5-5": ["low"],
    "us.anthropic.claude-fable-5-1": ["premium"],
    "us.anthropic.claude-opus-5-5": ["high"],
    "us.anthropic.claude-sonnet-5-5": ["medium"],
    "us.anthropic.claude-haiku-5-5": ["low"],
  },
  "kimi-coding": { k3: ["high"], "kimi-for-coding": ["medium"] },
  "github-copilot": {
    "claude-fable-5.1": ["premium"],
    "claude-opus-5.5": ["high"],
    "claude-sonnet-5.5": ["medium"],
  },
  "google-antigravity": {
    "claude-opus-5-5": ["high"],
    "claude-sonnet-5-5": ["medium"],
    "gemini-4-carbon": ["high"],
    "gemini-4-neon": ["medium"],
    "gemini-4-hydrogen": ["low"],
  },
  "opencode-go": {
    "kimi-k3": ["high"],
    "grok-4.7": ["medium"],
    "gpt-6-luna": ["low"],
    "claude-haiku-5-5": ["low"],
  },
};

/** Its models were offered for some days before any had a starting level, so an empty provider says nothing. */
const LATE_STARTERS = "google-antigravity";

/**
 * Whether an earlier step, or a starting list older than `STARTED_AT`
 * remembers, may have placed this model: those generations' ids
 * (`frozenNames`) and the two `migrateGpt6Slots` moved saved levels onto.
 */
const placedForThem = (id: string) => frozenNames(id) || id === "gpt-6-sol" || id === "gpt-6-luna";

function saved(db: AppDatabase, key: string): Record<string, unknown> | undefined {
  // i18n-exempt: SQL, never shown
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  if (!row) return undefined;
  try {
    return record(JSON.parse(row.value));
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The offerings levels were written for before anyone could set one (`migrateModelSlots`), so they prove nothing. */
function converted(db: AppDatabase): Set<unknown> {
  const accounts = Object.values(record(saved(db, "model-activation")?.accounts) ?? {});
  return new Set(accounts.flatMap((account) => list(record(account)?.known)));
}

/**
 * Marks `settings["model-slots"]` as the person's own levels (`own`,
 * docs/saved-data/own-levels.md) where the saved record can only be theirs:
 * a model at a level no starting list ever gave it, or a provider whose
 * starting models were all taken out of every level. A record that could be
 * the starting levels stays unmarked until the person next changes one.
 * `ModelSlots` alone writes the mark afterward; removing `own` reverses it.
 */
export const migration: Migration = (db) => {
  const state = saved(db, "model-slots");
  const assignments = record(state?.assignments);
  if (!state || !assignments || state.own !== undefined) return;
  const before = converted(db);
  const served = record(saved(db, "served-starters")?.starters) ?? {};
  const split = (key: string) => {
    const slash = key.indexOf("/");
    return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
  };
  const startedAt = (provider: string, id: string): unknown[] => [
    ...(STARTED_AT[provider]?.[id] ?? []),
    ...list(record(served[provider])?.[id]),
  ];
  const placed = Object.entries(assignments)
    .map(([key, slots]) => ({ key, slots: list(slots), ...split(key) }))
    .filter(({ slots }) => slots.length > 0);
  const chosen = placed.some(
    ({ key, provider, id, slots }) =>
      !before.has(key) &&
      !placedForThem(id) &&
      slots.some((slot) => !startedAt(provider, id).includes(slot)),
  );
  const offered = list(state.seen).filter((key): key is string => typeof key === "string");
  const emptied = offered.some((key) => {
    const { provider, id } = split(key);
    return (
      provider !== LATE_STARTERS &&
      !before.has(key) &&
      STARTED_AT[provider]?.[id] !== undefined &&
      !placed.some((row) => row.provider === provider)
    );
  });
  if (!chosen && !emptied) return;
  // i18n-exempt: SQL, never shown
  db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
    JSON.stringify({ ...state, own: true }),
    "model-slots",
  );
};
