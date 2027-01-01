import type { Card } from "@shared/cards";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { takeCharacterNotice } from "../character/emoteSignal";
import {
  NO_NEW_PASS,
  newCardIndex,
  newPassAfter,
  newPassDrawn,
  shownEntry,
  stackOf,
  unreadAround,
} from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell, settle, throughDoor } from "./storeTestKit";

describe('"N new" on the stack (INF-4541)', () => {
  const ready = (id: string, overrides: Partial<Card> = {}) =>
    card({ id, status: "ready", body: id, createdAt: 1_000_000_000_000, ...overrides });
  const state = () => useShellStore.getState();
  const shownId = () => shownEntry(state())?.id;
  const reset = () => {
    takeCharacterNotice();
    resetShell();
  };
  beforeEach(reset);
  afterEach(reset);

  // INF-4541: "N new" shows the first new card in the pager's order besides the shown one.
  it("shows each new card in the pager's order, then stays when no other card is new", () => {
    const a = ready("a", { actions: DECIDE, seen: true });
    const b = ready("b", { actions: DECIDE, seen: true });
    const c = ready("c", { actions: DECIDE, seen: false });
    const d = ready("d", { actions: DECIDE, seen: false });
    state().applyCards([a, b, c, d]);
    state().focusCard("b");
    expect(state().unreadCardIds).toEqual(["c", "d"]);
    state().showNewCard();
    expect(shownId()).toBe("c");
    state().showNewCard();
    expect(shownId()).toBe("d");
    state().showNewCard();
    expect(shownId()).toBe("d");
  });

  // INF-4547 review, the captain's answer: "Skip cards a press already showed until your computer
  // confirms them", with "the existing client-side optimistic prediction" (the intent table's seen).
  it("walks on through the new cards before the owner's seen marks come back", async () => {
    const shared = (id: string, update = `${id}-1`) =>
      ready(id, {
        actions: DECIDE,
        lifecycleId: `${id}-life`,
        currentUpdateId: update,
        currentUpdateSeen: false,
      });
    const owners = [shared("a"), shared("b"), shared("c"), shared("d")];
    // Each sighting waits for the owner's answer, which `answers` holds.
    const answers = new Map<string, (taken: boolean) => void>();
    const { cards } = throughDoor({
      cards: {
        seenUpdate: (id: string, _lifecycle: string, _update: string) =>
          new Promise<void>((resolve, reject) =>
            answers.set(id, (taken) => (taken ? resolve() : reject(new Error("Not taken")))),
          ),
      },
    });
    const see = (id: string) => void cards.seenUpdate(id, `${id}-life`, `${id}-1`).catch(() => {});
    state().applyCards(owners);
    expect(shownId()).toBe("a");
    see("a");
    state().showNewCard();
    expect(shownId()).toBe("b");
    see("b");
    state().showNewCard();
    expect(shownId()).toBe("c");
    see("c");
    expect(unreadAround(stackOf(state()), 2, state().unreadCardIds)).toEqual({
      before: 0,
      after: 1,
    });
    // The owner's list without the marks yet keeps them read.
    state().applyCards(owners);
    expect(state().unreadCardIds).toEqual(["d"]);
    state().showNewCard();
    expect(shownId()).toBe("d");
    // The owner's mark settles a sighting; a newer update voids one, and the card is new again.
    state().applyCards([
      { ...owners[0], currentUpdateSeen: true },
      { ...owners[1], currentUpdateId: "b-2" },
      owners[2],
      owners[3],
    ] as Card[]);
    expect(state().presses.map(({ intent }) => intent.card)).toEqual(["c"]);
    expect(state().unreadCardIds).toEqual(["b", "d"]);
    // A sighting the owner did not take leaves its card as the owner's last list says.
    answers.get("c")?.(false);
    await settle();
    expect(state().unreadCardIds).toEqual(["b", "c", "d"]);
  });

  // INF-4547 review: with no sighting at all (the owner out of reach), each press still reaches a
  // new card it has not shown. INF-8231 gap 6, the captain's pick "Change the code: the Mac stops
  // after one pass too": once each new card was shown and drew it stops rather than going round,
  // so seen marks that never land cannot keep it looping.
  it("shows each new card once and then stops, with no sightings", () => {
    const shared = (id: string) =>
      ready(id, {
        actions: DECIDE,
        lifecycleId: `${id}-life`,
        currentUpdateId: `${id}-1`,
        currentUpdateSeen: false,
      });
    state().applyCards([shared("a"), shared("b"), shared("c"), shared("d")]);
    const drew = () => {
      const entry = shownEntry(state());
      if (entry) state().noteNewDrawn(entry);
    };
    drew();
    const pressed: (string | undefined)[] = [];
    for (let i = 0; i < 5; i++) {
      state().showNewCard();
      drew();
      pressed.push(shownId());
    }
    expect(pressed).toEqual(["b", "c", "d", "d", "d"]);
    expect(state().unreadCardIds).toEqual(["a", "b", "c", "d"]);
    const shown = stackOf(state());
    expect(newCardIndex(shown, state().cardIndex, state().unreadCardIds, state().newPass)).toBe(-1);
  });

  // INF-8231 gap 6's approved plan: "returns once to a card passed before its body drew, as the
  // phone does" (docs/ios.md, INF-7399), since nobody read that card.
  it("comes back once to a card it passed before its body drew, then stops", () => {
    const shared = (id: string) =>
      ready(id, {
        actions: DECIDE,
        lifecycleId: `${id}-life`,
        currentUpdateId: `${id}-1`,
        currentUpdateSeen: false,
      });
    state().applyCards([shared("a"), shared("b"), shared("c"), shared("d")]);
    const drew = () => {
      const entry = shownEntry(state());
      if (entry) state().noteNewDrawn(entry);
    };
    drew();
    const pressed: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) {
      state().showNewCard();
      // c is left at once, before its body draws, the first time it is shown.
      if (!(shownId() === "c" && !pressed.includes("c"))) drew();
      pressed.push(shownId());
    }
    expect(pressed).toEqual(["b", "c", "d", "c", "c", "c"]);
  });

  // INF-8231 gap 6, as the phone's rule (docs/ios.md, INF-7399): a card update that arrives after
  // the pass is new to "N new" again, and so is a card that arrives new after it.
  it("shows a card again after the pass once a newer update of it arrives, and a card new since", () => {
    const shared = (id: string, update = `${id}-1`) =>
      ready(id, {
        actions: DECIDE,
        lifecycleId: `${id}-life`,
        currentUpdateId: update,
        currentUpdateSeen: false,
      });
    // Each card drew while shown, so nothing waits for a return.
    const press = () => {
      state().showNewCard();
      const entry = shownEntry(state());
      if (entry) state().noteNewDrawn(entry);
    };
    state().applyCards([shared("a"), shared("b"), shared("c")]);
    const first = shownEntry(state());
    if (first) state().noteNewDrawn(first);
    press();
    press();
    press();
    expect(shownId()).toBe("c");
    state().applyCards([shared("a"), shared("b", "b-2"), shared("c"), shared("e")]);
    press();
    expect(shownId()).toBe("b");
    press();
    expect(shownId()).toBe("e");
    press();
    expect(shownId()).toBe("e");
  });
});

// INF-8231 gap 6, as a rule for every stack: with no seen mark landing, "N new" from any shown
// entry first shows each other new entry once, in the pager's order; then it comes back once to
// each new entry it passed before its body drew, and to nothing else, and then shows nothing.
// A seeded loop over generated stacks (the project adds no property-test package).
describe('"N new" over generated stacks with no seen mark landing', () => {
  it("shows each other new entry once, in order, returns once to each undrawn one, then stops (2,000 stacks, seed 8231)", () => {
    let seed = 8231;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    for (let round = 0; round < 2_000; round++) {
      const count = 1 + Math.floor(random() * 8);
      const shown = Array.from({ length: count }, (_, i) =>
        card({ id: `c${i}`, status: "ready", currentUpdateId: `c${i}-${round}` }),
      );
      const unread = shown.filter(() => random() < 0.6).map((entry) => entry.id);
      const start = Math.floor(random() * count);
      const firstPass = shown
        .filter((entry, i) => i !== start && unread.includes(entry.id))
        .map((entry) => entry.id);
      let at = start;
      let pass = NO_NEW_PASS;
      const undrawn = new Set<string>();
      // Each time an entry comes up, its body draws before the next press or it does not.
      const comeUp = (index: number) => {
        const entry = shown[index];
        if (!entry) return;
        if (random() < 0.5) pass = newPassDrawn(pass, entry);
        else if (unread.includes(entry.id)) undrawn.add(entry.id);
      };
      comeUp(start);
      const pressed: string[] = [];
      for (let press = 0; press <= 2 * count; press++) {
        const to = newCardIndex(shown, at, unread, pass);
        const entry = shown[to];
        if (!entry) break;
        pass = newPassAfter(shown, shown[at], entry, unread, pass);
        pressed.push(entry.id);
        at = to;
        if (pressed.length <= firstPass.length) comeUp(to);
      }
      const label = `round ${round}`;
      expect(pressed.slice(0, firstPass.length), label).toEqual(firstPass);
      const returns = pressed.slice(firstPass.length);
      expect(new Set(returns).size, label).toBe(returns.length);
      for (const id of returns) expect(undrawn.has(id), label).toBe(true);
      // The entry shown when the presses end is not returned to: it is in front of the reader.
      const last = shown[at]?.id;
      for (const id of undrawn) if (id !== last) expect(returns, label).toContain(id);
    }
  });
});
