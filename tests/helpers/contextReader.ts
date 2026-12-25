/**
 * What a model holds after reading the first mate's contexts in order, read
 * by the rule a complete context's `delivery` words state (`DELIVERY_COMPLETE`,
 * docs/orchestrator-contract.md "What a context carries"). It is written from
 * those words, never from `ContextDelivery`, so a test that compares what it
 * holds with the facts as they stand checks what the model can read back.
 */

export type HeldContext = Record<string, unknown>;

/** The field each row section names its rows by, as the first mate's context renders them. */
export const CONTEXT_ROW_IDS: Readonly<Record<string, string>> = {
  repos: "repo_id",
  crew: "task_id",
  firstmate_tasks: "task_id",
  open_cards: "card_id",
  open_asks: "ask_id",
  schedules: "id",
  backlog: "project",
};

/** Row sections that add new rows as they come, their oldest leaving unannounced. */
export const CONTEXT_ROLLING: readonly string[] = ["recent_fleet_outcomes"];

/** Facts of one input alone: the next input's own replace them, or they are gone. */
export const CONTEXT_TURN_ONLY: readonly string[] = [
  "delivery",
  "as_of",
  "knowledge",
  "captain_resolutions",
  "thread_activity",
  "visible_card_hint",
  "about",
  "captain_at",
  "recovery",
];

export type ContextShape = {
  ids: Readonly<Record<string, string>>;
  rolling: readonly string[];
  turnOnly: readonly string[];
};

const FIRST_MATE: ContextShape = {
  ids: CONTEXT_ROW_IDS,
  rolling: CONTEXT_ROLLING,
  turnOnly: CONTEXT_TURN_ONLY,
};

type RowChange = { changed?: Record<string, unknown>[]; removed?: string[] };

function isRowChange(value: unknown): value is RowChange {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => key === "changed" || key === "removed")
  );
}

/**
 * Read one decoded context on top of what is held: a complete one replaces
 * it; a changes one replaces whole sections, drops removed ids and sections,
 * and lays each changed row's fields over the held row with the same id, or
 * over nothing for a row it does not hold, a field given as an empty string
 * leaving it.
 */
export function readContext(
  held: HeldContext,
  context: HeldContext,
  shape: ContextShape = FIRST_MATE,
): HeldContext {
  if (String(context.delivery ?? "").startsWith("complete")) return { ...context };
  const next: HeldContext = Object.fromEntries(
    Object.entries(held).filter(([name]) => !shape.turnOnly.includes(name)),
  );
  for (const name of (context.removed_sections as string[] | undefined) ?? []) delete next[name];
  for (const [name, value] of Object.entries(context)) {
    if (name === "removed_sections") continue;
    const id = shape.ids[name];
    const rolling = shape.rolling.includes(name);
    if ((!id && !rolling) || !isRowChange(value)) {
      next[name] = value;
      continue;
    }
    const prior = Array.isArray(next[name]) ? (next[name] as Record<string, unknown>[]) : [];
    const rows = id ? prior.filter((row) => !value.removed?.includes(String(row[id]))) : [...prior];
    for (const row of value.changed ?? []) {
      const at = id ? rows.findIndex((was) => was[id] === row[id]) : -1;
      const merged: Record<string, unknown> = { ...(at < 0 ? {} : rows[at]), ...row };
      for (const [field, given] of Object.entries(row)) if (given === "") delete merged[field];
      if (at < 0) rows.push(merged);
      else rows[at] = merged;
    }
    next[name] = rows;
  }
  return next;
}

/** What a model holds after reading these decoded contexts in order. */
export function readContexts(
  contexts: readonly HeldContext[],
  shape: ContextShape = FIRST_MATE,
): HeldContext {
  return contexts.reduce<HeldContext>((held, context) => readContext(held, context, shape), {});
}
