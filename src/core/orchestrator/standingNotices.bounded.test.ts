/**
 * Formal verification (bounded check, from the goal: "unread notices, saved
 * ones too, fold by what each kind means, keeping added guidance, take-backs
 * and each override").
 * Rule: "Reading the folded notices tells a crewmate all that reading every
 * notice would: the same policies and allowed list last, the guidance the
 * newest policies added as current and every other added section as an earlier
 * change's, every yes taken back, and for each override the same last word on
 * it; and unread notices leave one for the policies, one for the list and one
 * for each override."
 *
 * Every order of 3 notices over all kinds, and every order of 4 within one
 * kind, each with every choice of which rows a turn already carried. A
 * carried row was either read by its conversation, which is then not served
 * its words again, or not; the rule holds both ways. What is told is worked
 * out by reading the facts in order, apart from the fold.
 *
 * Each order also arrives one notice at a time with a fold after each, as the
 * sweeps of an idle task's lane fold it, with every choice of the folds after
 * which a turn carried all that waited.
 */
import { afterAll, describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { INBOX_ATTEMPT_MAX, type InboxRow, InboxStore } from "../storage/inboxStore";
import { foldStandingNotices } from "./standingNotices";
import type { WakeFacts } from "./wakes";

const task = { id: "t1", key: "INF-1", title: "Count presses" };

/** One notice of each sort; `at` numbers the state it tells, as each change tells a new one. */
const policies =
  (...guidance: string[]) =>
  (at: number): WakeFacts => ({
    kind: "task-policies-changed",
    task,
    policies: {
      delivery: { value: "direct-pr", source: "project" },
      autonomy: { value: false, source: "project" },
      rigor: { value: "standard", source: "task", requested: "standard" },
      revision: at,
    },
    ...(guidance.length > 0 ? { guidance } : {}),
  });
const allowed =
  (taken?: string) =>
  (at: number): WakeFacts => ({
    kind: "task-allowed-changed",
    task,
    allowed: { allowances: [{ words: "Yes", covers: `Check ${at}`, card: `card-${at}`, at }] },
    ...(taken ? { takenBack: { words: taken, covers: "The load test" } } : {}),
  });
const override =
  (words: string, withdrawn = false) =>
  (): WakeFacts => ({
    kind: "task-override-changed",
    task,
    override: { words, holds: ["asks-first"], until: "task" },
    ...(withdrawn ? { withdrawn: true as const } : {}),
  });

const KINDS = {
  policies: [
    policies(),
    policies("# Careful"),
    policies("# Previews"),
    policies("# Careful", "# Previews"),
  ],
  allowed: [allowed(), allowed("Yes, use it"), allowed("Yes, spend it")],
  overrides: [
    override("Merge it."),
    override("Merge it.", true),
    override("Skip the review."),
    override("Skip the review.", true),
  ],
};
type Make = (at: number) => WakeFacts;

function* orders(of: readonly Make[], length: number): Generator<Make[]> {
  if (length === 0) yield [];
  else for (const rest of orders(of, length - 1)) for (const one of of) yield [...rest, one];
}

/** What reading `read` in order leaves a crewmate knowing. */
function known(read: readonly (WakeFacts | undefined)[]) {
  const guidance = new Set<string>();
  let current: readonly string[] = [];
  const taken = new Set<string>();
  const overrides = new Map<string, boolean>();
  let revision: number | undefined;
  let list: string | undefined;
  for (const facts of read) {
    if (facts?.kind === "task-policies-changed") {
      revision = facts.policies.revision;
      current = facts.guidance ?? [];
      for (const section of [...(facts.guidanceBefore ?? []), ...current]) guidance.add(section);
    } else if (facts?.kind === "task-allowed-changed") {
      list = JSON.stringify(facts.allowed);
      for (const yes of [...(facts.takenBackBefore ?? []), facts.takenBack])
        if (yes) taken.add(yes.words);
    } else if (facts?.kind === "task-override-changed")
      overrides.set(facts.override.words, facts.withdrawn === true);
  }
  return JSON.stringify([
    revision,
    list,
    [...current].sort(),
    [...guidance].filter((section) => !current.includes(section)).sort(),
    [...taken].sort(),
    [...overrides].sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);
}

/** Which notice a fold may leave one of. */
const about = (facts: WakeFacts | undefined) =>
  facts?.kind === "task-override-changed" ? facts.override.words : facts?.kind;

describe("the standing notices, folded", () => {
  const db = freshDatabase();
  const inbox = new InboxStore(db, { now: () => 1_000 });
  afterAll(() => db.close());

  const facts = (rows: readonly InboxRow[]) => rows.map((row) => row.facts);
  const fold = () => foldStandingNotices(inbox, "t1", Number.POSITIVE_INFINITY);
  /** A turn carried `ids` and handed them back unsettled. */
  const carry = (ids: readonly number[]) => {
    inbox.markDelivered([...ids]);
    inbox.release([...ids]);
  };

  /** The rows a turn carried, and what those turns read, oldest first. */
  type Folded = { tried: ReadonlySet<number>; heard: readonly (WakeFacts | undefined)[] };
  function check(order: readonly Make[], carried: number, folded: () => Folded): string[] {
    const { tried, heard } = folded();
    const after = inbox.allFor("t1");
    inbox.deleteFor("t1");
    const told = order.map((make, at) => make(at));
    const all = known(told);
    const name = `${JSON.stringify(told)}, carried ${carried.toString(2)}`;
    return [
      ...(known(facts(after)) === all ? [] : [`${name}: served whole`]),
      ...(known([...heard, ...facts(after.filter((row) => !tried.has(row.id)))]) === all
        ? []
        : [`${name}: carried rows already read`]),
      ...(carried === 0 && new Set(facts(after).map(about)).size !== after.length
        ? [`${name}: more than one left`]
        : []),
    ];
  }

  const WAYS = {
    "folded once": (order: readonly Make[], carried: number): Folded => {
      const ids = order.map((make, at) => inbox.enqueue("t1", { facts: make(at) }));
      const tried = new Set(ids.filter((_, at) => carried & (1 << at)));
      carry([...tried]);
      const heard = facts(inbox.allFor("t1").filter((row) => tried.has(row.id)));
      fold();
      return { tried, heard };
    },
    "folded after each arrival": (order: readonly Make[], carried: number): Folded => {
      const tried = new Set<number>();
      const heard: (WakeFacts | undefined)[] = [];
      for (const [at, make] of order.entries()) {
        inbox.enqueue("t1", { facts: make(at) });
        fold();
        if (!(carried & (1 << at))) continue;
        const waiting = inbox.allFor("t1").filter((row) => !tried.has(row.id));
        carry(waiting.map((row) => row.id));
        heard.push(...facts(waiting));
        for (const row of waiting) tried.add(row.id);
      }
      return { tried, heard };
    },
  };

  for (const [name, of, length] of [
    ["all kinds", Object.values(KINDS).flat(), 3],
    ["the policies", KINDS.policies, 4],
    ["the allowed list", KINDS.allowed, 4],
    ["overrides", KINDS.overrides, 4],
  ] as const)
    for (const [way, folded] of Object.entries(WAYS))
      it(`tell the same as every order of ${length} of ${name}, ${way}`, () => {
        const wrong: string[] = [];
        db.transaction(() => {
          for (const order of orders(of, length))
            for (let carried = 0; carried < 1 << length; carried += 1)
              wrong.push(...check(order, carried, () => folded(order, carried)));
        })();
        expect(wrong.slice(0, 3)).toEqual([]);
      });

  it("leave a set-aside row, one that holds its lane, one whose attempts are spent, a message and one past a send's own row as they are", () => {
    const facts = policies("# Careful")(1);
    const setAside = inbox.enqueue("t2", { facts });
    inbox.markEscalated(setAside);
    const holds = inbox.enqueue("t2", { facts });
    db.prepare("UPDATE inbox SET stuck_at = 1 WHERE id = ?").run(holds);
    const spent = inbox.enqueue("t2", { facts });
    db.prepare("UPDATE inbox SET attempts = ? WHERE id = ?").run(INBOX_ATTEMPT_MAX, spent);
    const older = inbox.enqueue("t2", { facts });
    const newer = inbox.enqueue("t2", { facts: policies()(2) });
    const message = inbox.enqueue("t2", "Rebase and report.");
    const later = inbox.enqueue("t2", { facts: policies()(3) });
    foldStandingNotices(inbox, "t2", message);
    const left = inbox.allFor("t2").map((row) => row.id);
    expect(left).toEqual([setAside, holds, spent, newer, message, later]);
    expect(left).not.toContain(older);
  });
});
