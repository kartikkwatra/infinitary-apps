import { proposedQuestions } from "@shared/cardQuestions";
import { type Card, type CardAnswer, cardAnswersSchema, cardPresentation } from "@shared/cards";
import { usageTokens } from "@shared/usage";
import {
  CREW_GAP_MS,
  keptRecommendation,
  longestRun,
  PEAK_CREW_WINDOW_MS,
  type UsageWrapped,
  type UsageWrappedModel,
  type UsageWrappedQuery,
  wholeShares,
} from "@shared/usageWrapped";
import { declaredChoice } from "./cardRowEnding";
import { CardStore, type ResolutionHead } from "./cardStore";
import type { AppDatabase } from "./db";
import { prepared } from "./statements";
import {
  FIRSTMATE_USAGE_TASK_ID,
  localDate,
  localDates,
  localDayStart,
  type UsageNames,
  type UsageStore,
} from "./usageStore";

/**
 * Usage's Wrapped numbers (docs/usage.md, "Wrapped"), read beside the
 * summary from the facts the record already keeps: finished tasks, change
 * receipts, answered cards and the usage ledger. Counts and measures only:
 * nothing here returns a project name, a task title or a card's words.
 */

/**
 * One period's Wrapped numbers. The ledger total and the finished tasks come
 * from the usage store (`wrappedBasis`), by the summary's own rules, so the
 * estimate and the finished count are the ones Usage shows.
 */
export function usageWrapped(
  usage: UsageStore,
  query: UsageWrappedQuery,
  options: { now: number; names: UsageNames },
): UsageWrapped {
  const { now } = options;
  const db = usage.database;
  const { closes, ledgerDays, total, since: from } = usage.wrappedBasis(query, now);
  const firstClose = closes[0];
  const lastClose = closes[closes.length - 1];
  // The period's recorded days: a ledger day or a finished task's local day.
  // Dates as YYYY-MM-DD compare in calendar order.
  const recorded = [
    ledgerDays.first,
    ledgerDays.last,
    ...(firstClose === undefined ? [] : [localDate(firstClose)]),
    ...(lastClose === undefined ? [] : [localDate(lastClose)]),
  ]
    .filter((day): day is string => day !== null)
    .sort();
  const firstDay = recorded[0];
  const lastDay = recorded[recorded.length - 1];
  // All time starts on the first recorded day.
  const since =
    from ??
    (firstDay === undefined ? null : localDayStart(new Date(`${firstDay}T00:00:00`).getTime()));
  const byDay = new Map<string, number>();
  for (const at of closes) byDay.set(localDate(at), (byDay.get(localDate(at)) ?? 0) + 1);
  const days =
    since === null
      ? []
      : localDates(since, Math.max(now, lastClose ?? now)).map((date) => ({
          date,
          finished: byDay.get(date) ?? 0,
        }));

  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const at of closes) {
    const weekday = new Date(at).getDay();
    weekdays[weekday] = (weekdays[weekday] ?? 0) + 1;
  }
  const most = Math.max(...weekdays);
  const run = longestRun(days.map((day) => day.finished));

  const decisions = decisionsSince(db, from);
  const merged = mergedSince(db, from);
  const crew = crewTime(db, from);
  const crewMs = crew.reduce((sum, row) => sum + row.ms, 0);
  const named = crew
    .filter((row): row is CrewRow & { model: string } => row.model !== null && row.ms > 0)
    .sort((a, b) => b.ms - a.ms || keyOf(a).localeCompare(keyOf(b)));
  const shares = wholeShares(named.map((row) => row.ms));
  // Named once, by nameUsageWrapped below.
  const models = named.map(
    (row, index): UsageWrappedModel => ({
      provider: row.provider,
      providerName: null,
      model: row.model,
      name: row.model,
      share: shares[index] ?? 0,
    }),
  );
  const peak = peakCrew(db, from, FIRSTMATE_USAGE_TASK_ID);

  return nameUsageWrapped(
    {
      query,
      since,
      at: now,
      ...(firstDay === undefined ? {} : { firstDay }),
      ...(lastDay === undefined ? {} : { lastDay }),
      ...(closes.length > 0 ? { finished: closes.length } : {}),
      ...(merged > 0 ? { merged } : {}),
      ...(decisions.made > 0 ? { decisions } : {}),
      ...(closes.length > 0 ? { bestDay: weekdays.indexOf(most) } : {}),
      models,
      ...(total.counted > 0 ? { tokens: usageTokens(total) } : {}),
      ...(total.cost === null ? {} : { cost: total.cost }),
      ...(crewMs > 0 ? { crewMs } : {}),
      ...(peak > 0 ? { peakCrew: peak } : {}),
      ...(run > 0 ? { longestRunDays: run } : {}),
      days,
    },
    options.names,
  );
}

/** A Wrapped answer with its models named as Settings names them. */
export function nameUsageWrapped(wrapped: UsageWrapped, names: UsageNames): UsageWrapped {
  return {
    ...wrapped,
    models: wrapped.models.map((model) => ({
      ...model,
      providerName: model.provider === null ? null : names.provider(model.provider),
      name:
        model.provider === null
          ? model.model
          : names.model({ provider: model.provider, id: model.model }),
    })),
  };
}

/**
 * The cards the captain answered in the period with one of the choices
 * they offered, as the closing offer showed them (`resolutionHeadsSince`),
 * each kept or changed (`keptRecommendation`). A choice the first mate, a
 * crewmate or the app made is no answer of the captain's, nor is a card put
 * away, read or withdrawn, even with a reason spelled like one of its
 * actions (`declaredChoice`).
 * Only a card that reads as a decision counts (`cardPresentation`): one the
 * host authored, such as a stalled task's Nudge or an approval, is an
 * attention the crew recommended nothing on.
 */
function decisionsSince(
  db: AppDatabase,
  from: number | null,
): { made: number; kept: number; changed: number } {
  const cardOf = (cardId: string): { author: Card["author"]; answers?: CardAnswer[] } | null => {
    // i18n-exempt: SQL, never shown to a person
    const row = prepared(db, "SELECT author, answers_json FROM cards WHERE id = ?").get(cardId) as
      | { author: Card["author"]; answers_json: string | null }
      | undefined;
    if (!row) return null;
    if (!row.answers_json) return { author: row.author };
    try {
      const parsed = cardAnswersSchema.safeParse(JSON.parse(row.answers_json));
      return parsed.success ? { author: row.author, answers: parsed.data } : { author: row.author };
    } catch {
      // An unreadable answer row reads as no answers, as every other card reader takes it.
      return { author: row.author };
    }
  };
  // The body the captain answered: the closing offer's as shown, else the
  // card's own. Read only for a card with a changed answer, so the heads
  // stay without words.
  const shownBody = (head: ResolutionHead): string => {
    const offered = head.offerId
      ? (prepared(
          db,
          // i18n-exempt: SQL, never shown to a person
          `SELECT json_extract(payload_json, '$.body') AS body FROM card_observations
           WHERE id = ? AND card_id = ? AND kind = 'offer' AND json_valid(payload_json)`,
        ).get(head.offerId, head.cardId) as { body: unknown } | undefined)
      : undefined;
    if (typeof offered?.body === "string") return offered.body;
    // i18n-exempt: SQL, never shown to a person
    const own = prepared(db, "SELECT body FROM cards WHERE id = ?").get(head.cardId) as
      | { body: string }
      | undefined;
    return own?.body ?? "";
  };
  let kept = 0;
  let changed = 0;
  for (const head of new CardStore(db).resolutionHeadsSince(from ?? 0)) {
    const action = declaredChoice(head.ending, head.actions);
    if (action === undefined) continue;
    const card = cardOf(head.cardId);
    if (!card || cardPresentation({ author: card.author, actions: head.actions }) !== "decision")
      continue;
    const verdict = keptRecommendation({
      action,
      actions: head.actions,
      ...(card.answers ? { answers: card.answers } : {}),
      proposed: card.answers?.some((answer) => answer.changed)
        ? proposedQuestions(shownBody(head))
        : new Set(),
    });
    if (verdict === true) kept++;
    else if (verdict === false) changed++;
  }
  return { made: kept + changed, kept, changed };
}

/** Changes whose receipt says they merged at or after `from`, dated by the receipt, else the row's last write. */
function mergedSince(db: AppDatabase, from: number | null): number {
  return (
    prepared(
      db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT COUNT(*) AS n FROM changes
       WHERE json_extract(receipt_json, '$.outcome') = 'merged'
         AND (@from IS NULL OR COALESCE(json_extract(receipt_json, '$.at'), updated_at) >= @from)`,
    ).get({ from }) as { n: number }
  ).n;
}

type CrewRow = { provider: string | null; model: string | null; ms: number };

/**
 * Crew time by model: for each task, the time from one model response to
 * its next, each gap counted up to `CREW_GAP_MS`, and given to the model of
 * the response that ended it. A task's first response in the period has no
 * gap before it, so it adds nothing.
 */
function crewTime(db: AppDatabase, from: number | null): CrewRow[] {
  return prepared(
    db,
    // i18n-exempt: SQL, never shown to a person
    `WITH gaps AS (
       SELECT provider, model, at - LAG(at) OVER (PARTITION BY task_id ORDER BY at, id) AS gap
       FROM usage_events
       WHERE @from IS NULL OR at >= @from
     )
     SELECT provider, model, SUM(MIN(gap, @cap)) AS ms
     FROM gaps WHERE gap IS NOT NULL
     GROUP BY provider, model`,
  ).all({ from, cap: CREW_GAP_MS }) as CrewRow[];
}

/**
 * The most tasks on the record, the first mate's own conversation aside,
 * with a model response in one `PEAK_CREW_WINDOW_MS` window.
 */
function peakCrew(db: AppDatabase, from: number | null, firstmate: string): number {
  const row = prepared(
    db,
    // i18n-exempt: SQL, never shown to a person
    `SELECT MAX(n) AS peak FROM (
       SELECT COUNT(DISTINCT e.task_id) AS n
       FROM usage_events e JOIN tasks t ON t.id = e.task_id
       WHERE e.task_id <> @firstmate AND (@from IS NULL OR e.at >= @from)
       GROUP BY e.at / CAST(@window AS INTEGER)
     )`,
  ).get({ from, firstmate, window: PEAK_CREW_WINDOW_MS }) as { peak: number | null };
  return row.peak ?? 0;
}

function keyOf(row: CrewRow): string {
  return `${row.provider ?? ""}/${row.model ?? ""}`;
}
