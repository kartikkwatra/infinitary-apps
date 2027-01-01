import type { Card } from "@shared/cards";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it } from "vitest";
import { listLines, reconcileStack, type StackState, stackOf } from "./stack";
import { card, DECIDE } from "./storeTestKit";

/**
 * The captain's ask for a focus mode: while a decision is being read, a note
 * waits in silence and a card that asks something is named without taking the
 * card's place (docs/project-focus.md, "Focus mode").
 */

const reading = card({
  id: "launch",
  status: "ready",
  actions: DECIDE,
  title: "Choose the launch window",
});
const note = card({ id: "note", status: "ready", title: "The review is ready to read" });
const first = card({ id: "gate", status: "ready", actions: DECIDE, title: "Plan the gate" });
const second = card({ id: "berth", status: "ready", actions: DECIDE, title: "Plan the berth" });
const merged = card({
  id: "merged",
  status: "ready",
  author: "crewmate",
  taskId: "meter",
  title: "The meter fix is merged",
  risk: {
    declared: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "A meter label only" }]),
    ) as RiskDeclaration,
  },
});

const EMPTY: StackState = {
  cards: [],
  records: [],
  cardIndex: 0,
  unreadCardIds: [],
  heldBackCardIds: [],
  cardsSeeded: false,
  listOpen: false,
};

function apply(state: StackState, cards: Card[], on: boolean, holdsBack?: (card: Card) => boolean) {
  const next = reconcileStack(state, cards, holdsBack, false, on);
  const after: StackState = { ...state, ...next.state, cards };
  return { state: after, asking: next.asking, shown: stackOf(after)[after.cardIndex]?.id };
}

describe("focus mode on the card stack", () => {
  it("holds a note and names two decisions that follow, the shown card staying", () => {
    const start = apply(EMPTY, [reading], true);
    const noted = apply(start.state, [reading, note], true);
    expect(noted.state.focusHeldCardIds).toEqual(["note"]);
    expect(noted.asking).toBe(0);
    const one = apply(noted.state, [reading, note, first], true);
    const two = apply(one.state, [reading, note, first, second], true);
    expect([one.asking, two.asking]).toEqual([1, 1]);
    expect(two.state.focusAskedCardIds).toEqual(["gate", "berth"]);
    expect(two.state.focusHeldCardIds).toEqual(["note"]);
    expect(stackOf(two.state).map((entry) => entry.id)).not.toContain("note");
    expect(two.shown).toBe("launch");
  });

  it("goes back to the card being read when a held card opened from the list closes", () => {
    const start = apply(EMPTY, [reading], true);
    const held = apply(start.state, [reading, note], true);
    const asked = apply(held.state, [reading, note, first], true);
    const peeking: StackState = {
      ...asked.state,
      cardIndex: 1,
      focusHeldCardIds: [],
      heldBackCardIds: [],
      focusPeek: { opened: "note", from: "launch" },
    };
    const closed = apply(peeking, [reading, first], true);
    expect(closed.shown).toBe("launch");
    expect(closed.state.focusPeek).toBeNull();
  });

  it("offers the held cards once the last shown card closes", () => {
    const start = apply(EMPTY, [reading], true);
    const held = apply(start.state, [reading, note, merged], true);
    expect(held.state.focusOffer).toBeNull();
    const finished = apply(held.state, [note, merged], true);
    expect(finished.state.focusOffer).toEqual({ why: "finished", ids: ["note", "merged"] });
    expect(stackOf(finished.state)).toEqual([]);
  });

  it("returns the held cards marked new when turned off", () => {
    const start = apply(EMPTY, [reading], true);
    const held = apply(start.state, [reading, note], true);
    const off = apply(held.state, [reading, note], false);
    expect(off.state.focusHeldCardIds).toEqual([]);
    expect(off.state.unreadCardIds).toContain("note");
    expect(off.state.focusOffer).toEqual({ why: "off", ids: ["note"] });
  });

  it("holds and names a crewmate's cards when its close-out releases them", () => {
    const closing = (entry: Card): Card => ({
      ...entry,
      author: "crewmate",
      taskId: "meter",
      awaiting: "close-out",
    });
    const released = (entry: Card): Card => ({ ...closing(entry), awaiting: undefined });
    const start = apply(EMPTY, [reading], true);
    const written = apply(start.state, [reading, closing(note), closing(first)], true);
    expect(written.state.focusHeldCardIds).toEqual([]);
    expect(written.asking).toBe(0);
    const up = apply(written.state, [reading, released(note), released(first)], true);
    expect(up.state.focusHeldCardIds).toEqual(["note"]);
    expect(up.state.focusAskedCardIds).toEqual(["gate"]);
    expect(up.asking).toBe(1);
  });

  it("holds a note no longer once the captain writes under it", () => {
    const start = apply(EMPTY, [reading], true);
    const held = apply(start.state, [reading, note], true);
    const replied: Card = { ...note, awaiting: "answer", sentBackAt: 5 };
    const wrote = apply(held.state, [reading, replied], true);
    expect(wrote.state.focusHeldCardIds).toEqual([]);
    expect(stackOf(wrote.state).map((entry) => entry.id)).toContain("note");
  });

  it("names a decision the project focus held once it comes onto the stack", () => {
    const start = apply(EMPTY, [reading], true);
    const away = apply(start.state, [reading, first], true, (entry) => entry.id === "gate");
    expect(away.asking).toBe(0);
    const back = apply(away.state, [reading, first], true);
    expect(stackOf(back.state).map((entry) => entry.id)).toContain("gate");
    expect(back.state.focusAskedCardIds).toEqual(["gate"]);
  });

  it("names an author's answer on a decision, and not on the one being read", () => {
    const waiting = (entry: Card): Card => ({ ...entry, awaiting: "answer", sentBackAt: 5 });
    const behind = apply(EMPTY, [reading, waiting(first)], true);
    const answered = apply(behind.state, [reading, first], true);
    expect([answered.asking, answered.state.focusAskedCardIds]).toEqual([1, ["gate"]]);
    const read = apply(EMPTY, [waiting(reading)], true);
    const redrawn = apply(read.state, [reading], true);
    expect([redrawn.asking, redrawn.state.focusAskedCardIds]).toEqual([0, []]);
  });

  const ids = (state: StackState) => stackOf(state).map((entry) => entry.id);

  it("leaves only the cards that ask on the stack, notes open before it came on included", () => {
    const before = apply(EMPTY, [note, reading, merged, first], false);
    const on = apply(
      { ...before.state, cardIndex: 1, unreadCardIds: [] },
      before.state.cards,
      true,
    );
    expect(ids(on.state)).toEqual(["launch", "gate"]);
    expect(on.state.focusHeldCardIds).toEqual(["note", "merged"]);
    expect([on.asking, on.shown]).toEqual([0, "launch"]);
    // Read before, they are back with nothing said of them.
    const off = apply(on.state, before.state.cards, false);
    expect(ids(off.state)).toEqual(["note", "launch", "merged", "gate"]);
    expect([off.state.focusOffer, off.state.unreadCardIds, off.shown]).toEqual([
      null,
      [],
      "launch",
    ]);
  });

  it("holds what was already open when the window opens with it on", () => {
    const seeded = apply(EMPTY, [note, reading], true);
    expect(ids(seeded.state)).toEqual(["launch"]);
    expect(seeded.state.focusHeldCardIds).toEqual(["note"]);
    const notes = apply(EMPTY, [note, merged], true);
    expect(notes.state.focusOffer).toEqual({ why: "finished", ids: ["note", "merged"] });
  });

  it("keeps the note being read until the captain moves off it", () => {
    const all = [note, reading, first];
    const on = apply(apply(EMPTY, all, false).state, all, true);
    const onNote = apply(
      { ...on.state, cardIndex: 0, heldBackCardIds: [], focusHeldCardIds: [] },
      all,
      true,
    );
    expect([onNote.shown, ids(onNote.state)]).toEqual(["note", ["note", "launch", "gate"]]);
    const moved = apply({ ...onNote.state, cardIndex: 2 }, all, true);
    expect([moved.shown, ids(moved.state)]).toEqual(["gate", ["launch", "gate"]]);
  });

  it("keeps an answer to the captain's own words until it is read", () => {
    const waiting: Card = { ...note, awaiting: "answer", sentBackAt: 5 };
    const asked = apply(EMPTY, [reading, waiting], true);
    const answered = apply(asked.state, [reading, note], true);
    const later = apply(answered.state, [reading, note, first], true);
    expect(ids(later.state)).toEqual(["launch", "note", "gate"]);
    expect(later.state.unreadCardIds).toContain("note");
    const read = apply({ ...later.state, unreadCardIds: ["gate"] }, later.state.cards, true);
    expect(ids(read.state)).toEqual(["launch", "gate"]);
  });

  it("counts no note that is put aside or that the project focus holds back", () => {
    const all: Card[] = [reading, { ...note, minimized: true }, merged];
    const on = apply(EMPTY, all, true, (entry) => entry.id === "merged");
    expect(on.state.focusHeldCardIds).toEqual([]);
    expect(
      listLines(on.state, [all[1] as Card, { ...first, minimized: true }], true).aside,
    ).toEqual([{ ...first, minimized: true }]);
  });
});
