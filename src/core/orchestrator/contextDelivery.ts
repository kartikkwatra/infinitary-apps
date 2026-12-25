import { createHash } from "node:crypto";

/**
 * What one model context has read of the first mate's saved facts
 * (INF-1712, docs/orchestrator-contract.md "What a context carries"): a
 * context's first input carries every section whole, and each later input
 * carries only the sections, rows and fields that changed since the model
 * read them, with the ones gone named as removed (INF-16819: a changed row
 * carries its id fields and its changed fields, never itself whole again).
 *
 * The model's view advances only on the backend's read witness
 * (`input_read`), never when an input is built or queued, so an unread
 * steer or a failed turn sends its changes again. Each read applies its
 * own changes in read order, which is how the model read them; a fold,
 * a new conversation or anything else that leaves the view uncertain resets
 * it, and the next input is complete again. A session reopened on the same
 * conversation, its transcript as the model read it, keeps the view
 * (`attach`): what that conversation read is still in it.
 */

/** One section of a context: rows by a stable id, or one value. */
export type ContextSection =
  | {
      kind: "rows";
      rows: ReadonlyArray<ContextRow>;
      /**
       * Rows leave without being named removed: the section adds its new rows as they come and
       * its oldest drop off unannounced, as a recent-outcomes list does.
       */
      rolling?: true;
    }
  /**
   * `value` undefined: the section is empty now. `same`, when given, decides "unchanged" in
   * place of the value, for a value whose words move without its state changing.
   */
  | { kind: "whole"; value: unknown; same?: unknown };

/**
 * A row's `value` is what goes out. For a row whose value is an object, `same` names the fields
 * whose words move with the clock and what decides whether each changed (a time-only field maps
 * to a constant); a field it does not name is decided by its value. For any other row, `same`
 * replaces the whole value in that decision.
 */
export type ContextRow = { id: string; value: unknown; same?: unknown };

/** One field as the model holds it: what decides a change, and the words it last read. */
type FieldView = { key: string | undefined; raw: string | undefined };
/** A row the model holds: by field for an object row, else its one decision key. */
type RowView = string | Map<string, FieldView>;
type View = Map<string, string | Map<string, RowView>>;

type RowChange =
  | { whole: RowView }
  /** Fields the model read anew; a field whose raw is undefined was shown empty. */
  | { fields: Map<string, FieldView> };

type Change =
  | { kind: "rows"; set: Map<string, RowChange>; removed: string[] }
  | { kind: "whole"; set?: string; removed?: true };

type Offer = { complete: boolean; view: View; changes: Map<string, Change>; onRead?: () => void };

/** The newest offers kept for a read witness; older inputs were never read. */
const OFFERS_KEPT = 32;

// A complete context says once how a later one reads, so the per-turn "changes" line stays a
// word (INF-10098); every context after a fold or a restart is complete again. Field-level
// changes (INF-16819, part 3 of INF-16813's plan): a changed row carries only what changed.
export const DELIVERY_COMPLETE =
  "complete: every saved section as it stands now; a section not listed is empty. A later context with delivery changes carries only what changed since the last context you read: a section, row or field not listed there is unchanged. A changed row carries its id fields and only its fields that changed, each replacing that field of the row you hold; a field given as an empty string is now empty; a row you have not read since this complete context comes whole. A time inside a crew row (reported_at, the since-times in line_wait and job, the time in check_back) is as of when that field's words last changed or the row came whole; crew_status reads it now. quota is sent again when an account's state changes, such as running out, coming back, a held reading or a reader offer; its percentages in between are as of when it was sent, and app_state with action refresh-usage reads current usage. removed names row ids no longer current; removed_sections names sections now empty.";
export const DELIVERY_CHANGES = "changes";

export class ContextDelivery {
  /** The model's view, undefined when the next input must be complete. */
  private view: View | undefined;
  /** The conversation whose reads the view holds. */
  private conversation: string | undefined;
  private offers = new Map<string, Offer>();
  private expected = new Map<string, Offer[]>();

  get completeNext(): boolean {
    return this.view === undefined;
  }

  /**
   * Forget the model's view: the next context is complete. Inputs already
   * sent keep their expected reads, since one still queued may be read after
   * that complete one and replace what it said.
   */
  reset(): void {
    this.view = undefined;
  }

  /**
   * A session opened on `conversation`: the view stays when it is the one
   * the view was read in, and is forgotten otherwise. Inputs sent to another
   * conversation are dropped with it, so none of their reads lands here.
   */
  attach(conversation: string): void {
    if (conversation === this.conversation) return;
    this.conversation = conversation;
    this.view = undefined;
    this.offers.clear();
    this.expected.clear();
  }

  /**
   * The sections to serve: every one when the view is unknown, else the
   * changes. Pure until `offer` names the body it went out in.
   */
  render(sections: Record<string, ContextSection>): {
    payload: Record<string, unknown>;
    complete: boolean;
    offer: Omit<Offer, "onRead">;
  } {
    const complete = this.view === undefined;
    const before = this.view ?? new Map();
    const payload: Record<string, unknown> = {};
    const removedSections: string[] = [];
    const view: View = new Map();
    const changes = new Map<string, Change>();
    for (const [name, section] of Object.entries(sections)) {
      if (section.kind === "whole") {
        const was = before.get(name);
        if (section.value === undefined) {
          if (!complete && typeof was === "string") {
            removedSections.push(name);
            changes.set(name, { kind: "whole", removed: true });
          }
          continue;
        }
        const key = stable(section.same ?? section.value);
        view.set(name, key);
        if (complete || was !== key) {
          payload[name] = section.value;
          changes.set(name, { kind: "whole", set: key });
        }
        continue;
      }
      const was = before.get(name);
      const prior = complete || !(was instanceof Map) ? new Map<string, RowView>() : was;
      const rows = new Map<string, RowView>();
      const changed: unknown[] = [];
      const set = new Map<string, RowChange>();
      for (const row of section.rows) {
        const now = rowView(row);
        const held = prior.get(row.id);
        const diff = held === undefined ? { kind: "whole" as const } : rowDiff(row, held, now);
        if (diff === "same") {
          if (held !== undefined) rows.set(row.id, held);
        } else if (diff.kind === "whole" || held === undefined) {
          rows.set(row.id, now);
          changed.push(row.value);
          set.set(row.id, { whole: now });
        } else {
          rows.set(row.id, withFields(held, diff.fields));
          changed.push(diff.payload);
          set.set(row.id, { fields: diff.fields });
        }
      }
      const gone = [...prior.keys()].filter((id) => !rows.has(id));
      const removed = section.rolling ? [] : gone;
      view.set(name, rows);
      if (complete) {
        if (changed.length > 0) payload[name] = changed;
      } else if (changed.length > 0 || removed.length > 0) {
        payload[name] = {
          ...(changed.length > 0 ? { changed } : {}),
          ...(removed.length > 0 ? { removed } : {}),
        };
      }
      // A rolling section's row that left drops from the model's view unannounced.
      changes.set(name, { kind: "rows", set, removed: gone });
    }
    // A section the model holds that this render does not name at all is gone.
    if (!complete) {
      for (const [name, was] of before) {
        if (name in sections) continue;
        if (was instanceof Map) {
          if (was.size === 0) continue;
          payload[name] = { removed: [...was.keys()] };
          changes.set(name, { kind: "rows", set: new Map(), removed: [...was.keys()] });
        } else {
          removedSections.push(name);
          changes.set(name, { kind: "whole", removed: true });
        }
      }
    }
    if (removedSections.length > 0) payload.removed_sections = removedSections;
    return { payload, complete, offer: { complete, view, changes } };
  }

  /** The built context's body went out (or may): remember it for its read. */
  offer(body: string, offer: Omit<Offer, "onRead">, onRead?: () => void): void {
    this.offers.delete(body);
    this.offers.set(body, { ...offer, ...(onRead ? { onRead } : {}) });
    while (this.offers.size > OFFERS_KEPT) {
      const oldest = this.offers.keys().next().value;
      if (oldest === undefined) break;
      this.offers.delete(oldest);
    }
  }

  /** An exact input was sent: the contexts it carries count once its read is witnessed. */
  expect(framedText: string): void {
    const carried = [...this.offers].filter(([body]) => framedText.includes(body));
    if (carried.length === 0) return;
    const sha = sha256(framedText);
    this.expected.set(sha, [...(this.expected.get(sha) ?? []), ...carried.map(([, o]) => o)]);
    while (this.expected.size > OFFERS_KEPT) {
      const oldest = this.expected.keys().next().value;
      if (oldest === undefined) break;
      this.expected.delete(oldest);
    }
  }

  /** The backend read the input with this digest: the model now holds what it carried. */
  read(textSha256: string): void {
    const offers = this.expected.get(textSha256);
    if (!offers) return;
    this.expected.delete(textSha256);
    for (const offer of offers) {
      if (offer.complete) this.view = cloneView(offer.view);
      else if (this.view) applyChanges(this.view, offer.changes);
      // A change read after a reset is not a view: the next input stays complete.
      offer.onRead?.();
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** What the model would hold after reading this row whole. */
function rowView(row: ContextRow): RowView {
  if (!isRecord(row.value)) return stable(row.same ?? row.value) as string;
  const same = isRecord(row.same) ? row.same : {};
  const fields = new Map<string, FieldView>();
  for (const field of new Set([...Object.keys(row.value), ...Object.keys(same)])) {
    const raw = row.value[field] === undefined ? undefined : stable(row.value[field]);
    const key = field in same ? stable(same[field]) : raw;
    if (raw !== undefined || key !== undefined) fields.set(field, { key, raw });
  }
  return fields;
}

/**
 * How a held row differs from the row now: the same, whole again, or the fields to send. A
 * field goes only when its decision key moved, so a field whose key keeps only its words (a
 * clock) is held as of when its words last moved or the row went whole.
 */
function rowDiff(
  row: ContextRow,
  held: RowView,
  now: RowView,
):
  | "same"
  | { kind: "whole" }
  | { kind: "fields"; fields: Map<string, FieldView>; payload: Record<string, unknown> } {
  if (typeof now === "string" || typeof held === "string") {
    if (typeof now === "string" && now === held) return "same";
    return { kind: "whole" };
  }
  const value = row.value as Record<string, unknown>;
  const fields = new Map<string, FieldView>();
  for (const name of [...now.keys(), ...[...held.keys()].filter((name) => !now.has(name))]) {
    const is = now.get(name) ?? { key: undefined, raw: undefined };
    if (held.get(name)?.key !== is.key) fields.set(name, is);
  }
  if (fields.size === 0) return "same";
  const payload: Record<string, unknown> = {};
  // The field equal to the row's id goes first, so its reader knows the row.
  for (const name of Object.keys(value)) if (value[name] === row.id) payload[name] = value[name];
  for (const [name, is] of fields) payload[name] = is.raw === undefined ? "" : value[name];
  return { kind: "fields", fields, payload };
}

/** A held row after its reader takes these fields: a field shown empty leaves it. */
function withFields(held: RowView, fields: Map<string, FieldView>): RowView {
  const next = new Map(held as Map<string, FieldView>);
  for (const [name, field] of fields) {
    if (field.raw === undefined && field.key === undefined) next.delete(name);
    else next.set(name, field);
  }
  return next;
}

function applyChanges(view: View, changes: Map<string, Change>): void {
  for (const [name, change] of changes) {
    if (change.kind === "whole") {
      if (change.removed) view.delete(name);
      else if (change.set !== undefined) view.set(name, change.set);
      continue;
    }
    const was = view.get(name);
    const rows = was instanceof Map ? was : new Map<string, RowView>();
    for (const id of change.removed) rows.delete(id);
    for (const [id, row] of change.set) {
      if ("whole" in row) {
        // A reader merges a changed row over the one it holds, whole or not, so a field
        // only an earlier input read out of order sent stays with it; the view keeps it
        // too, and the next input sends that field empty.
        const held = rows.get(id);
        rows.set(
          id,
          held instanceof Map && row.whole instanceof Map
            ? new Map([...held, ...row.whole])
            : row.whole,
        );
        continue;
      }
      // Fields for a row the model no longer holds, as when an input that removed it was read
      // first: its reader keeps them as a fragment, so the view keeps them too, and the next
      // input removes the row or sends what it lacks.
      const held = rows.get(id);
      rows.set(id, withFields(held instanceof Map ? held : new Map(), row.fields));
    }
    view.set(name, rows);
  }
}

function cloneView(view: View): View {
  return new Map(
    [...view].map(([name, value]) => [
      name,
      value instanceof Map
        ? new Map([...value].map(([id, row]) => [id, row instanceof Map ? new Map(row) : row]))
        : value,
    ]),
  );
}

/** Key order never makes a row look changed. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
