import type { CardPlace } from "@shared/cardPlace";
import type { Card, CardAwaiting } from "@shared/cards";
import { describe, expect, it } from "vitest";
import type { CardService } from "../src/core/orchestrator/cardService";
import { runCardIdOf } from "../src/core/orchestrator/runCards";
import { seedTask } from "../src/core/tasks/seedTask";
import { setup } from "./helpers/cardServiceHarness";
import { freeSpentMemory } from "./helpers/spentMemory";

/**
 * INF-15559's approved plan, part 2: "put aside then bring forward returns
 * a card to its place, a row's move moves only its holder, and no move
 * changes answers, thread, task or turn owner", with one exception the
 * card service keeps: bring forward shows a crewmate's card held for its
 * close-out now (`CardRelease.shown`). The captain's ask: "we need
 * to be able to move the cards either from put aside to in front of the
 * user or the other way."
 *
 * A bounded check on the real card service, over every sequence of up to
 * three moves - put aside, bring back (the minus's request with false) and
 * bring forward (`inf:cards:show`) - on one card in each state: standing
 * alone with no wait, waiting for its author's answer or for its
 * crewmate's close-out, put aside or not; or a row of an automation card,
 * with the row and that card each put aside or not. A second card stands
 * on the stack beside it. Each move's expected place is worked out from
 * the plan's words (`expected`), never read from the code under test.
 */

const RULE = "r-weekly-reach";
const RUN_CARD = runCardIdOf(RULE);
const TARGET = "card-target";
const BESIDE = "card-beside";

type Move = "aside" | "back" | "forward";
type Case =
  | { row: false; wait: "none" | CardAwaiting; minimized: boolean }
  | { row: true; minimized: boolean; holderAside: boolean };

const BOOLS = [false, true];
const CASES: Case[] = [
  ...(["none", "answer", "close-out"] as const).flatMap((wait) =>
    BOOLS.map((minimized): Case => ({ row: false, wait, minimized })),
  ),
  ...BOOLS.flatMap((minimized) =>
    BOOLS.map((holderAside): Case => ({ row: true, minimized, holderAside })),
  ),
];
const MOVES: Move[] = ["aside", "back", "forward"];
/** Every sequence of moves up to three long. */
const SEQUENCES: Move[][] = [[]];
for (let length = 1; length <= 3; length++)
  for (const start of SEQUENCES.filter((one) => one.length === length - 1))
    for (const move of MOVES) SEQUENCES.push([...start, move]);

const question = (id: string, taskId: string, n: number): Card => ({
  id,
  taskId,
  author: "crewmate",
  priority: 30,
  title: `Send this week's reach export ${n}?`,
  meta: "crewmate",
  body: "<p>The export is drafted for 14 subscribers.</p>",
  actions: [
    { id: "send", label: "Send it", default: true },
    { id: "hold", label: "Hold it" },
  ],
  createdAt: 1_000 + n,
  lifecycleId: `life-${id}`,
  offerId: `offer-${id}`,
  status: "ready",
});

/** The same question as its crewmate writes it. */
const decisionOf = ({ title, body, actions }: Card) => ({ title, body, actions });

/** Lay out one case: the card under check, its automation card for a row, and a card beside them. */
function layOut(one: Case) {
  const { tasks, cardStore, gates, make } = setup();
  seedTask(tasks, {
    id: "export",
    title: "Send the weekly reach export",
    status: "idle",
    ...(one.row ? { shape: { kind: "implement", internal_step: true } } : {}),
  });
  seedTask(tasks, { id: "other", title: "Write the release note", status: "idle" });
  if (one.row)
    tasks.capture.saveOrigin(
      "export",
      { kind: "automation", ruleId: RULE, name: "Weekly reach export", run: 7 },
      true,
    );
  const closeOut = !one.row && one.wait === "close-out";
  if (!closeOut)
    cardStore.upsert({
      ...question(TARGET, "export", 1),
      ...(!one.row && one.wait === "answer" ? { awaiting: "answer" as const } : {}),
      ...(one.minimized ? { minimized: true } : {}),
    });
  cardStore.upsert(question(BESIDE, "other", 2));
  const cards = make();
  // A restart releases every close-out wait, so a card waits for its
  // crewmate's close-out only once written after the cards are up.
  const target = closeOut
    ? cards.emitCrewmateCard("export", decisionOf(question(TARGET, "export", 1)), "m")
    : TARGET;
  if (closeOut && one.minimized) cards.setMinimized(target, true);
  cardStore.appendMessage({ cardId: target, who: "captain", text: "Is the list current?" });
  cards.runCardRows();
  if (one.row) {
    if (!cards.get(RUN_CARD)) throw new Error("the automation drew no card for its row");
    if (one.holderAside) cards.setMinimized(RUN_CARD, true);
  }
  /** A task as saved, less the time it was last written. */
  const task = (id: string) => {
    const { updatedAt: _at, ...rest } = tasks.get(id) ?? {};
    return rest;
  };
  return { cards, task, gates, target };
}

/** The place each move should leave, from the plan's words alone. */
function expected(one: Case, moves: Move[]): CardPlace {
  if (one.row) {
    // A row's move moves its automation card; the row's own mark is never read.
    let holderAside = one.holderAside;
    for (const move of moves) holderAside = move === "aside";
    return {
      place: "inside",
      holder: RUN_CARD,
      holderPlace: { place: holderAside ? "aside" : "on_stack" },
    };
  }
  let wait = one.wait;
  let aside = one.minimized;
  for (const move of moves) {
    aside = move === "aside";
    // Bring forward shows a crewmate's card held for its close-out now; an
    // author's answer it never stands in for.
    if (move === "forward" && wait === "close-out") wait = "none";
  }
  if (wait === "answer") return { place: "waiting", wait: { for: "answer" } };
  if (wait === "close-out")
    return {
      place: "waiting",
      wait: { for: "close-out", writer: { kind: "crewmate", taskId: "export" } },
    };
  return { place: aside ? "aside" : "on_stack" };
}

function run(cards: CardService, move: Move, id: string): void {
  if (move === "forward") cards.showOpenCard(id);
  else cards.setMinimized(id, move === "aside");
}

/**
 * What no move may change: each card but its put-aside mark and its wait,
 * the thread, each task as saved (its status, so whose turn it is, among
 * them) and the captain gates the card service synced.
 */
function untouched(
  cards: CardService,
  target: string,
  task: (id: string) => Record<string, unknown>,
  gates: string[],
) {
  const own = (id: string) => {
    const card = cards.get(id);
    if (!card) return undefined;
    const { minimized: _aside, awaiting: _wait, ...rest } = card;
    return rest;
  };
  return {
    target: own(target),
    beside: cards.get(BESIDE),
    holder: own(RUN_CARD),
    thread: cards.thread(target).messages.map(({ who, text }) => ({ who, text })),
    tasks: [task("export"), task("other")],
    gates: [...gates],
  };
}

describe("card moves (INF-15559 part 2), every sequence of up to three moves", () => {
  it(`moves each of ${CASES.length} cards as the plan says, through ${SEQUENCES.length} sequences`, async () => {
    let checked = 0;
    for (const one of CASES)
      for (const moves of SEQUENCES) {
        const { cards, task, gates, target } = layOut(one);
        const label = JSON.stringify({ one, moves });
        const before = untouched(cards, target, task, gates);
        const rowMark = cards.get(target)?.minimized;
        expect(cards.place(target), label).toEqual(expected(one, []));
        moves.forEach((move, at) => {
          run(cards, move, target);
          expect(cards.place(target), `${label} after ${at + 1}`).toEqual(
            expected(one, moves.slice(0, at + 1)),
          );
        });
        expect(untouched(cards, target, task, gates), label).toEqual(before);
        // A row's move moves only its automation card: the row keeps its own
        // mark, and the card beside stays on the stack.
        if (one.row) expect(cards.get(target)?.minimized, label).toBe(rowMark);
        expect(cards.place(BESIDE), label).toEqual({ place: "on_stack" });
        cards.dispose();
        await freeSpentMemory();
        checked++;
      }
    expect(checked).toBe(CASES.length * SEQUENCES.length);
  }, 50_000);

  it("brings a card back to its place after put aside then bring forward", () => {
    for (const one of CASES) {
      const { cards, target } = layOut(one);
      const start = cards.place(target);
      run(cards, "aside", target);
      run(cards, "forward", target);
      const seen =
        start?.place === "on_stack" ||
        (start?.place === "inside" && start.holderPlace.place === "on_stack");
      // A card the captain could see is back where it was; one waiting for its
      // author's answer still waits for it.
      if (seen || (!one.row && one.wait === "answer"))
        expect(cards.place(target), JSON.stringify(one)).toEqual(start);
      cards.dispose();
    }
  });
});
