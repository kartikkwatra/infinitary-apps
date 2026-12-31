import type { InboxRow, InboxStore } from "../storage/inboxStore";
import { INBOX_ATTEMPT_MAX } from "../storage/inboxStore";
import type { WakeFacts } from "./wakes";

/**
 * A policy, override, allowance, kept-copy, left-computer, quiet hand-over or Review carefully notice: guidance a turn
 * carries, never a reason to start or resume one, nor the task moving.
 */
export function isStandingNotice(row: Pick<InboxRow, "facts">): boolean {
  return (
    row.facts?.kind === "task-policies-changed" ||
    row.facts?.kind === "away-copy-kept" ||
    row.facts?.kind === "left-computer-leftovers" ||
    (row.facts?.kind === "work-handed-over" && !row.facts.running) ||
    row.facts?.kind === "task-override-changed" ||
    row.facts?.kind === "task-allowed-changed" ||
    row.facts?.kind === "review-from-card"
  );
}

type Notice<K extends WakeFacts["kind"]> = InboxRow & { facts: Extract<WakeFacts, { kind: K }> };
type NoticeLane = Pick<InboxStore, "allForOfKinds" | "revise" | "transaction" | "withdraw">;

const FOLDED = ["task-policies-changed", "task-allowed-changed", "task-override-changed"] as const;

const ofKind =
  <K extends WakeFacts["kind"]>(kind: K) =>
  (row: InboxRow): row is Notice<K> =>
    row.facts?.kind === kind;

/**
 * Before a delivery reads the lane, up to row `through`: the notices still on it fold by what
 * their kind means (docs/inbox.md, "The standing notices"), each into one for what it is about.
 * A row that holds its lane or was set aside stays as it is.
 *
 * Rows past `through` are left out, or a send's own delivery, which reads none of them
 * (`CrewFacts.admit`), would lose a notice folded into one.
 */
export function foldStandingNotices(inbox: NoticeLane, taskId: string, through: number): void {
  const rows = inbox
    .allForOfKinds(taskId, FOLDED)
    .filter(
      (row) =>
        row.id <= through &&
        row.escalatedAt === null &&
        row.stuckAt === null &&
        row.attempts < INBOX_ATTEMPT_MAX,
    );
  const policies = rows.filter(ofKind("task-policies-changed"));
  const allowed = rows.filter(ofKind("task-allowed-changed"));
  const overrides = new Map<string, Notice<"task-override-changed">[]>();
  for (const row of rows.filter(ofKind("task-override-changed"))) {
    const { words, holds, until, direction } = row.facts.override;
    const about = JSON.stringify([words, holds, until, direction?.id, direction?.revision]);
    overrides.set(about, [...(overrides.get(about) ?? []), row]);
  }
  const groups = [policies, allowed, ...overrides.values()];
  if (groups.every((group) => group.length < 2)) return;
  inbox.transaction(() => {
    foldInto(inbox, policies, {
      adds: (facts) => [...(facts.guidanceBefore ?? []), ...(facts.guidance ?? [])],
      with: (facts, sections) => ({
        ...facts,
        guidanceBefore: sections.filter((section) => !facts.guidance?.includes(section)),
      }),
    });
    foldInto(inbox, allowed, {
      adds: (facts) => [
        ...(facts.takenBackBefore ?? []),
        ...(facts.takenBack ? [facts.takenBack] : []),
      ],
      with: (facts, taken) => {
        const before = taken.slice(0, -1);
        return {
          ...facts,
          takenBack: taken.at(-1),
          ...(before.length > 0 ? { takenBackBefore: before } : {}),
        };
      },
    });
    for (const same of overrides.values())
      foldInto(inbox, same, { adds: () => [], with: (facts) => facts });
  });
}

/**
 * `rows`, oldest first, become one: the newest one's state, with what every other one `adds`
 * beside it. A row a turn already carried is never rewritten, since its conversation can hold the
 * row's words and be served none of them again (`HeldWords`): the newest one no turn carried takes
 * them instead, and with none such the rows whose additions would be lost stay.
 */
function foldInto<Facts extends WakeFacts, Added>(
  inbox: NoticeLane,
  rows: readonly (InboxRow & { facts: Facts })[],
  part: { adds: (facts: Facts) => Added[]; with: (facts: Facts, all: Added[]) => Facts },
): void {
  const newest = rows.at(-1);
  if (!newest || rows.length < 2) return;
  const has = new Set(part.adds(newest.facts).map(nameOf));
  const lacked = rows.filter((row) =>
    part.adds(row.facts).some((added) => !has.has(nameOf(added))),
  );
  const unheard = rows.findLast(
    (row) => row.attempts === 0 && row.failures === 0 && row.cuts === 0,
  );
  const keep = new Set<InboxRow>(
    lacked.length === 0 ? [newest] : unheard ? [unheard] : [newest, ...lacked],
  );
  if (lacked.length > 0 && unheard) {
    const all = new Map(
      rows.flatMap((row) => part.adds(row.facts)).map((added) => [nameOf(added), added]),
    );
    inbox.revise(unheard.id, { facts: part.with(newest.facts, [...all.values()]) });
  }
  inbox.withdraw(rows.filter((row) => !keep.has(row)).map((row) => row.id));
}

/** An addition's words, so the same one told twice is kept once. */
function nameOf(added: unknown): string {
  return typeof added === "string"
    ? added
    : JSON.stringify(Object.entries(added as object).sort(([a], [b]) => (a < b ? -1 : 1)));
}
