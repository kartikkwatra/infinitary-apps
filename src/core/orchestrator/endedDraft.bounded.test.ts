/**
 * Rule (INF-19801's approved plan, part keep-ended-draft; outside request
 * #1082: a person lost the unsent picks on eight cards when their author
 * withdrew them): what the captain entered on a card reads back exactly as
 * last entered, however many withdrawals, late changes and restarts come
 * between, until they close the ended card, and then nothing does: its minus
 * puts the card aside while anything is unsent. Nothing but the drafts' own
 * table holds a value of it.
 *
 * A bounded check on the real writers (`CardStore`, `CardDrafts`,
 * `EndedCards`) over a real store, on a card in front of the captain and on
 * one they put aside: every order of up to five of a pick, the other pick,
 * words, the withdrawal, a restart and the Close; and every order of up to
 * four with its task's close as another ending, on the question it asked and
 * on a card that asked nothing, and the ended card put aside and brought
 * back; and every order of up to four with a put-off by the captain's reply
 * as the ending, whose card up counts only what they entered after it.
 * Expected values are kept by this file's own few lines, from the steps alone.
 *
 * Rule (the same plan, part carry-picks): a new decision card takes a pick
 * only from the one ended card of its author and task that asked the question
 * under the same name with exactly the same options; no other value reaches
 * it, two such cards bring nothing over, and nothing an agent reads changes.
 *
 * Bounded over the same writers with `CarriedPicks`: every pair of up to two
 * ended cards over nine ways to ask and four entries, against each of the
 * nine on the new card, by either author on either of two tasks, and under
 * the first ended card's own id; each new card one ended card was read for,
 * rewritten to each of the nine before the captain saw it; and every order
 * of up to five of a pick, the other pick, a withdrawal, asking again,
 * clearing, a restart and a Close, on one question that stays as it was.
 */
import { broughtOverCleared } from "@shared/cardDrafts";
import type { Card } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { describe, expect, it, vi } from "vitest";
import { CardStore } from "../storage/cardStore";
import { openInMemoryDatabase } from "../storage/db";
import { CardDrafts } from "./cardDrafts";
import { CarriedPicks } from "./carriedPicks";
import { EndedCards } from "./endedCards";

// The longest check, 39,020 orders, took 30 s on a hosted Linux machine.
vi.setConfig({ testTimeout: 120_000 });

const ENTERED = ["thursday", "friday", "words", "withdraw", "restart", "close"] as const;
const MOVED = [
  "friday",
  "words",
  "withdraw",
  "task-close",
  "task-close-note",
  "aside",
  "back",
  "restart",
  "close",
] as const;
const PUT_OFF = ["thursday", "friday", "words", "put-off", "aside", "restart", "close"] as const;
type Step = (typeof ENTERED | typeof MOVED | typeof PUT_OFF)[number];
const RUNS: readonly { steps: readonly Step[]; bound: number }[] = [
  { steps: ENTERED, bound: 5 },
  { steps: MOVED, bound: 4 },
  { steps: PUT_OFF, bound: 4 },
];
const PLACES = ["in front", "put aside"] as const;

const MARK = "kept-by-the-captain";
const WORDS = `${MARK} after the audit`;
const pick = (value: string): FrameAnswer => ({
  name: "day",
  values: [`${MARK}-${value}`],
  labels: [value],
  changed: true,
});
const card = (id: string, aside: boolean): Card => ({
  id,
  taskId: "survey",
  author: "crewmate",
  priority: 30,
  title: "Which day should the survey start?",
  meta: "crewmate 1",
  body: "<fieldset><legend>Start day</legend></fieldset>",
  actions: [{ id: "start", label: "Start on that day", default: true }],
  status: "ready",
  createdAt: 1000,
  lifecycleId: "opening-1",
  seen: true,
  ...(aside ? { minimized: true } : {}),
});

function* orders(): Generator<Step[]> {
  for (const { steps, bound } of RUNS) {
    let last: Step[][] = [[]];
    for (let length = 1; length <= bound; length += 1) {
      last = last.flatMap((before) => steps.map((step) => [...before, step]));
      yield* last;
    }
  }
}

/**
 * better-sqlite3 frees a collected statement's memory only on a later turn of the event loop, so a
 * loop over every case that never yields keeps each statement it compiled: 13.8 GB for this file.
 */
const freeStatements = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Every table but the drafts' own, whole: a card's row, its evidence, its events and every published view. */
function expectOnlyDraftsHoldIt(db: ReturnType<typeof openInMemoryDatabase>) {
  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT IN ('card_drafts') AND name NOT LIKE 'sqlite_%'",
    )
    .all();
  for (const { name } of tables) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all();
    expect(JSON.stringify(rows).includes(MARK), name).toBe(false);
  }
}

describe("what the captain entered on a card that ended", () => {
  it("reads back as last entered until they close it, then nothing, and only the drafts hold it", async () => {
    // One store for every order, each on a card of its own: migrating a database per order takes too long.
    const db = openInMemoryDatabase();
    let cases = 0;
    let keptAfterEnd = 0;
    let movedAside = 0;
    for (const place of PLACES)
      for (const steps of orders()) {
        await freeStatements();
        const id = `card-${cases}`;
        const label = `${place}: ${steps.join(", ")}`;
        const shown = card(id, place === "put aside");
        const start = () => {
          const store = new CardStore(db);
          const drafts = new CardDrafts(db, () => {});
          const ended = new EndedCards(
            store,
            { snapshot: () => [shown], scheduleBroadcast: () => {} },
            undefined,
            { tasks: { together: (write) => write() }, endedDrafts: drafts },
          );
          return { store, drafts, ended };
        };
        let app = start();
        app.store.upsert(shown);

        let state: "open" | "ended" | "gone" = "open";
        let day: string | undefined;
        let putOffDay: string | undefined;
        let words = "";
        let aside = place === "put aside";
        for (const step of steps) {
          if (step === "withdraw" || step === "task-close" || step === "task-close-note") {
            if (state !== "open") continue;
            const left = app.ended.leaving(id);
            const kept = db.transaction(() => {
              app.store.resolve(id, "withdrawn");
              return step === "withdraw"
                ? app.ended.end(left, { by: "crewmate", reason: "Asked again elsewhere." }, 2000)
                : app.ended.endWithTask(
                    left,
                    2000,
                    { line: "INF-12 closed." },
                    step === "task-close-note" ? "unsent" : undefined,
                  );
            })();
            app.ended.hold(id, kept);
            const stands = place === "in front" && step !== "task-close-note";
            state = stands || day || words ? "ended" : "gone";
          } else if (step === "put-off") {
            if (state !== "open") continue;
            const left = app.ended.leaving(id);
            const draft = app.drafts.kept(id);
            const stood = app.drafts.stood(id);
            const kept = db.transaction(() => {
              app.store.resolve(id, "put-off-by-reply");
              app.store.keepPutOff(id, {
                action: "put-off-by-reply",
                until: { kind: "word" },
                at: 2000,
                ...(draft ? { draft, stood } : {}),
              });
              const putOff = { line: "Put off by your reply." };
              return app.ended.end(left, { by: "crewmate", putOff }, 2000);
            })();
            app.ended.hold(id, kept);
            // One out of sight leaves, and its put-off holds all of it.
            state = place === "in front" ? "ended" : "gone";
            putOffDay = day;
          } else if (step === "aside" || step === "back") {
            // An open card's own move is the card service's (tests/card-moves.bounded.test.ts).
            if (state !== "ended") continue;
            app.ended.move(id, step === "aside");
            if (step === "back") aside = false;
            else if ((day && day !== putOffDay) || words) {
              movedAside += aside ? 0 : 1;
              aside = true;
            }
          } else if (step === "restart") {
            app = start();
            app.ended.restore();
          } else if (step === "close") {
            // An open card's corner puts it aside, so only an ended one closes.
            if (state !== "ended") continue;
            app.ended.closedByCaptain(id);
            state = "gone";
          } else {
            const answer = app.drafts.change(id, {
              since: app.drafts.of(id).revision,
              lifecycle: "opening-1",
              ...(step === "words" ? { words: WORDS } : { answers: [pick(step)] }),
            });
            expect("refused" in answer, label).toBe(state === "gone");
            if (state === "gone") continue;
            if (step === "words") words = WORDS;
            else day = step;
          }
          if (state === "gone") {
            day = undefined;
            words = "";
          }
          const read = app.drafts.of(id);
          expect(
            read.answers.map((answer) => answer.values),
            label,
          ).toEqual(day ? [[`${MARK}-${day}`]] : []);
          expect(read.words, label).toBe(words);
          if (state === "ended") {
            keptAfterEnd += day || words ? 1 : 0;
            expect(read.unsentPicks, label).toBe(day && day !== putOffDay ? 1 : 0);
            expect(app.ended.get(id)?.minimized === true, label).toBe(aside);
            // No agent's read says that it stands put aside, which only unsent entries allow.
            expect(app.ended.told.get(id)?.minimized, label).toBeUndefined();
            expect(JSON.stringify([app.ended.get(id), app.ended.stack()]), label).not.toContain(
              MARK,
            );
          }
        }
        cases += 1;
        // A put-off holds what was entered so far until its card returns, which this check has none of.
        app.store.keepPutOff(id, undefined);
        // The next order's restart reads no card of this one.
        if (state === "ended") app.ended.close(id);
      }

    expect(cases).toBe(
      2 * (6 + 6 ** 2 + 6 ** 3 + 6 ** 4 + 6 ** 5) +
        2 * (9 + 9 ** 2 + 9 ** 3 + 9 ** 4) +
        2 * (7 + 7 ** 2 + 7 ** 3 + 7 ** 4),
    );
    expect(keptAfterEnd).toBeGreaterThan(0);
    expect(movedAside).toBeGreaterThan(0);
    expectOnlyDraftsHoldIt(db);
  });
});

type Ask = {
  name: string;
  options: readonly string[];
  as: "radio" | "checkbox" | "select";
  writeIn?: true;
};
const D = ["thursday", "friday"] as const;
const ASKS: readonly Ask[] = [
  { name: "day", options: D, as: "radio", writeIn: true },
  { name: "day", options: ["friday", "thursday"], as: "select" },
  { name: "day", options: D, as: "checkbox", writeIn: true },
  { name: "day", options: ["thursday"], as: "radio", writeIn: true },
  { name: "day", options: ["thursday", "friday", "monday"], as: "radio", writeIn: true },
  // Sorted, D is its start: only the count of options tells the two apart.
  { name: "day", options: ["thursday", "friday", "wednesday"], as: "radio", writeIn: true },
  { name: "day", options: ["thursday", "Friday"], as: "radio", writeIn: true },
  { name: "start-day", options: D, as: "radio", writeIn: true },
  { name: "Day", options: D, as: "radio", writeIn: true },
];
/** What the captain left there, in values or in their own words. */
const ENTRIES = [
  { values: [] },
  { values: ["thursday"] },
  { values: ["thursday", "friday"] },
  { values: [], written: WORDS },
] as const satisfies readonly { values: readonly string[]; written?: string }[];
type Left = { ask: Ask; entry: (typeof ENTRIES)[number] };

function bodyOf({ name, options, as, writeIn }: Ask): string {
  if (as === "select")
    return `<select name="${name}"><option value="">Choose</option>${options.map((value) => `<option value="${value}">${value}</option>`).join("")}</select>`;
  const row = (value: string, more = "") =>
    `<label><input type="${as}" name="${name}" value="${value}"${more}> ${value}</label>`;
  return `<fieldset><legend>Start day</legend>${options.map((value) => row(value)).join("")}${writeIn ? row("other", " data-inf-write-in") : ""}</fieldset>`;
}

/** Whether a question can show an entry, from the shapes above alone. */
const canHold = (ask: Ask, { values, written }: Left["entry"] & { written?: string }) =>
  written
    ? ask.writeIn === true
    : values.length > 0 && (values.length === 1 || ask.as === "checkbox");
/** An answer without its labels, which no rule here reads. */
const plain = (answer: { name: string; values: readonly string[]; written?: string }) => ({
  name: answer.name,
  values: answer.values,
  written: answer.written,
});
const sameAsk = (a: Ask, b: Ask) =>
  a.name === b.name &&
  new Set([...a.options, ...b.options]).size === a.options.length &&
  a.options.length === b.options.length;

function carrying(db: ReturnType<typeof openInMemoryDatabase>, open: readonly Card[] = []) {
  const store = new CardStore(db);
  const drafts = new CardDrafts(db, () => {});
  const shown: Card[] = [...open];
  const ended = new EndedCards(
    store,
    { snapshot: () => shown, scheduleBroadcast: () => {} },
    undefined,
    { tasks: { together: (write) => write() }, endedDrafts: drafts },
  );
  ended.restore();
  const carried = new CarriedPicks(ended, drafts, () => false);
  const gone = (id: string) => {
    shown.splice(
      shown.findIndex((one) => one.id === id),
      1,
    );
  };
  return {
    store,
    drafts,
    ended,
    /** A new card as its owners put one up: the first mate's at once, a crewmate's off the stage and then on it. */
    raise(up: Card) {
      const found = carried.find(up);
      db.transaction(() => {
        if (ended.get(up.id)) store.reopen(up.id);
        store.upsert(up);
        if (up.author === "firstmate") carried.give(up, found);
        else carried.open(up, found);
      })();
      ended.close(up.id);
      shown.push(up);
      if (up.author === "crewmate" && !carried.arrive(up)) carried.give(up, carried.find(up));
    },
    /** A card on the stage rewritten by its author, unseen as every card here is. */
    rewrite(up: Card) {
      store.upsert(up);
      carried.revised(up);
    },
    withdraw(id: string) {
      const left = ended.leaving(id);
      const kept = db.transaction(() => {
        store.resolve(id, "withdrawn");
        return ended.end(left, { by: "crewmate", reason: "Asked again elsewhere." }, 2000);
      })();
      ended.hold(id, kept);
      gone(id);
    },
    gone,
    enter(id: string, answers: FrameAnswer[]) {
      const since = drafts.of(id).revision;
      expect(drafts.change(id, { since, lifecycle: "opening-1", answers })).toHaveProperty("draft");
    },
  };
}

describe("a new card that asks what an ended one asked", () => {
  it("takes a value only for the same name and options, from one ended card of its author and task", async () => {
    const db = openInMemoryDatabase();
    const app = carrying(db);
    const none: Left[] = [];
    const lefts = ASKS.flatMap((ask) => ENTRIES.map((entry): Left => ({ ask, entry })));
    const pairs = [
      none,
      ...lefts.map((one) => [one]),
      ...lefts.flatMap((a) => lefts.map((b) => [a, b])),
    ];
    const others = [
      { author: "crewmate", taskId: "survey" },
      { author: "firstmate", taskId: "survey" },
      { author: "crewmate", taskId: "buoys" },
    ] as const;
    let cases = 0;
    let brought = 0;
    let rewrites = 0;
    let dropped = 0;
    // Two ended cards of another author or task differ from one in nothing this check reads.
    for (const { author, taskId } of others)
      for (const pair of author === "crewmate" && taskId === "survey"
        ? pairs
        : pairs.filter((one) => one.length < 2)) {
        await freeStatements();
        const ended = pair.map(({ ask, entry }, at) => {
          const id = `ended-${cases}-${at}`;
          app.raise({ ...card(id, false), actions: [], body: bodyOf(ask) });
          app.enter(id, [
            {
              name: ask.name,
              changed: true,
              ...entry,
              values: [...entry.values],
              labels: entry.values.map(() => MARK),
            },
          ]);
          app.withdraw(id);
          return { id, ask, entry };
        });
        const fresh = `new-${cases}`;
        const [first] = ended;
        const ids = first && author === "crewmate" ? [fresh, first.id] : [fresh];
        for (const [id, ask] of ids.flatMap((one) => ASKS.map((ask) => [one, ask] as const))) {
          const label = `${author} on ${taskId} as ${id}: ${JSON.stringify([ask, pair])}`;
          const own = app.ended.get(id);
          const up = { ...card(id, false), author, taskId, body: bodyOf(ask) };
          const asked = JSON.stringify(up);
          db.exec("SAVEPOINT asked");
          app.raise(up);
          expect(JSON.stringify(up), label).toBe(asked);
          const matching =
            author === "crewmate" && taskId === "survey"
              ? ended.filter((one) => sameAsk(one.ask, ask) && canHold(ask, one.entry))
              : [];
          const from = matching.length === 1 ? matching[0] : undefined;
          const read = app.drafts.of(id);
          expect(read.answers.map(plain), label).toEqual(
            from ? [plain({ name: ask.name, ...from.entry })] : [],
          );
          expect(read.broughtOver, label).toEqual(from ? [ask.name] : undefined);
          const still = ended.filter((one) => one.id !== id);
          for (const one of still)
            expect(app.drafts.of(one.id).unsentPicks, label).toBe(one === from ? 0 : 1);
          expect(
            JSON.stringify(still.map((one) => app.ended.told.get(one.id))),
            label,
          ).not.toContain(MARK);
          brought += from ? 1 : 0;
          cases += 1;
          if (from && ended.length === 1)
            for (const now of ASKS) {
              db.exec("SAVEPOINT rewritten");
              app.rewrite({ ...up, body: bodyOf(now) });
              const holds = sameAsk(ask, now) && canHold(now, from.entry);
              const after = app.drafts.of(id);
              const rewritten = `${label}, rewritten as ${JSON.stringify(now)}`;
              expect(after.broughtOver, rewritten).toEqual(holds ? [ask.name] : undefined);
              expect(after.answers.map(plain), rewritten).toEqual([
                plain({ name: ask.name, ...(holds ? from.entry : { values: [] }) }),
              ]);
              rewrites += 1;
              dropped += holds ? 0 : 1;
              db.exec("ROLLBACK TO rewritten; RELEASE rewritten");
            }
          app.gone(id);
          db.exec("ROLLBACK TO asked; RELEASE asked");
          if (own) app.ended.hold(id, own);
        }
        for (const one of ended) app.ended.closedByCaptain(one.id);
      }
    // Fresh ids for one author and task, the first ended card's own id, then the other author or task.
    expect(cases).toBe(9 * (1 + 36 + 36 ** 2) + 9 * (36 + 36 ** 2) + 9 * (1 + 36) + 9 * (1 + 72));
    expect(brought).toBeGreaterThan(0);
    expect(rewrites).toBeGreaterThan(dropped);
    expect(dropped).toBeGreaterThan(0);
    expectOnlyDraftsHoldIt(db);
  });

  it("moves one pick from card to card in any order of steps, counted unsent on one card at most", async () => {
    const db = openInMemoryDatabase();
    const steps = ["thursday", "friday", "withdraw", "ask", "clear", "restart", "close"] as const;
    const body = bodyOf(ASKS[0] as Ask);
    type Asked = {
      id: string;
      state: "open" | "ended" | "gone";
      day?: string | undefined;
      /** It holds a pick from an ended card, untouched. */
      brought?: true | undefined;
      /** The pick a newer card took from it. */
      moved?: string | undefined;
    };
    let last: (typeof steps)[number][][] = [[]];
    let cases = 0;
    let carried = 0;
    for (let length = 1; length <= 5; length += 1) {
      last = last.flatMap((before) => steps.map((step) => [...before, step]));
      for (const order of last) {
        await freeStatements();
        const label = order.join(", ");
        const task = `survey-${cases}`;
        const cardOf = (at: number) => ({ ...card(`${task}-${at}`, false), taskId: task, body });
        let app = carrying(db);
        const asked: Asked[] = [];
        const isUnsent = (one: Asked) =>
          one.state === "ended" && one.day !== undefined && one.day !== one.moved;
        const ask = () => {
          // One at most: each new card takes the pick along. Two that both hold one are the check above.
          const from = asked.find(isUnsent);
          const next: Asked = { id: cardOf(asked.length).id, state: "open" };
          if (from) {
            next.day = from.day;
            next.brought = true;
            from.moved = from.day;
            carried += 1;
          }
          app.raise(cardOf(asked.length));
          asked.push(next);
        };
        ask();
        for (const step of order) {
          const open = asked.find((one) => one.state === "open");
          const ended = asked.filter((one) => one.state === "ended");
          if (step === "ask") {
            if (!open) ask();
          } else if (step === "withdraw") {
            if (!open) continue;
            app.withdraw(open.id);
            open.state = "ended";
          } else if (step === "restart")
            app = carrying(db, open ? [cardOf(asked.indexOf(open))] : []);
          else if (step === "clear") {
            if (!open?.brought) continue;
            app.enter(open.id, broughtOverCleared(["day"]));
            open.day = undefined;
            open.brought = undefined;
          } else if (step === "close") {
            const [oldest] = ended;
            if (!oldest) continue;
            app.ended.closedByCaptain(oldest.id);
            oldest.state = "gone";
            oldest.day = undefined;
          } else {
            // On the open card, else on the newest one still up.
            const on = open ?? ended.at(-1);
            if (!on) continue;
            app.enter(on.id, [{ name: "day", values: [step], labels: [MARK], changed: true }]);
            if (on.day !== step) on.brought = undefined;
            on.day = step;
          }
          for (const one of asked) {
            const read = app.drafts.of(one.id);
            expect(
              read.answers.flatMap((answer) => answer.values),
              label,
            ).toEqual(one.day ? [one.day] : []);
            expect(read.broughtOver, label).toEqual(
              one.state === "open" && one.brought ? ["day"] : undefined,
            );
            if (one.state === "ended") expect(read.unsentPicks, label).toBe(isUnsent(one) ? 1 : 0);
          }
        }
        // The next order's restart reads no card of this one.
        for (const one of asked) if (one.state === "ended") app.ended.closedByCaptain(one.id);
        cases += 1;
      }
    }
    expect(cases).toBe(7 + 7 ** 2 + 7 ** 3 + 7 ** 4 + 7 ** 5);
    expect(carried).toBeGreaterThan(0);
    expectOnlyDraftsHoldIt(db);
  });
});
