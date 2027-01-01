import { type Card, onStage } from "@shared/cards";
import { focusModeHolds } from "@shared/projectFocus";

/**
 * Focus mode's part of the card stack (docs/project-focus.md, "Focus mode"),
 * as a pure model beside `./stack.ts`: which arrivals are held, which the
 * focus column names, and when the held cards are offered back.
 */

/** The held cards offered back: the captain finished the shown ones, or turned focus off. */
export type FocusOffer = { why: "finished" | "off"; ids: string[] };

export type FocusModeStack = {
  /**
   * A held card the captain opened while reading another: closing it goes back
   * to that one, never on to a card that arrived meanwhile.
   */
  focusPeek: { opened: string; from: string } | null;
  /** Cards that ask nothing and arrived while on: off the stack. */
  focusHeldCardIds: string[];
  /** Cards that ask something and arrived while on, in the order they came. */
  focusAskedCardIds: string[];
  focusOffer: FocusOffer | null;
};

export const NO_FOCUS_MODE: FocusModeStack = {
  focusHeldCardIds: [],
  focusAskedCardIds: [],
  focusOffer: null,
  focusPeek: null,
};

type Before = Partial<FocusModeStack> & {
  cards: Card[];
  cardsSeeded: boolean;
  /**
   * Cards a refused press brings back. The window dropped them at the press,
   * so they would read as arrivals: a note would be held with its refusal
   * unseen, and a decision would chime again.
   */
  returning?: ReadonlySet<string>;
};

/**
 * The cards that reach this window's stage for the first time: new to it, or
 * released by their author's first close-out, which a crewmate's card waits
 * for off the stage (docs/card-threads.md, "When a card reaches the stage").
 */
function reachingStage(prev: Before, cards: Card[]): Set<string> {
  const before = new Map(prev.cards.map((card) => [card.id, card]));
  const first = cards.filter((card) => {
    if (!onStage(card) || prev.returning?.has(card.id)) return false;
    const was = before.get(card.id);
    if (was === undefined) return prev.cardsSeeded;
    return !onStage(was) && was.awaiting === "close-out";
  });
  return new Set(first.map((card) => card.id));
}

/**
 * The cards focus mode holds in this snapshot. Only an arrival is taken: a
 * card the window already had, put aside or away with its author included,
 * comes back as it would with focus off, and one the captain wrote under is
 * held no longer.
 */
export function heldByFocusMode(prev: Before, cards: Card[], on: boolean): string[] {
  if (!on) return [];
  const reaching = reachingStage(prev, cards);
  const held = new Set(prev.focusHeldCardIds);
  return cards
    .filter(
      (card) =>
        focusModeHolds(card) &&
        onStage(card) &&
        card.awaiting === undefined &&
        (held.has(card.id) || reaching.has(card.id)),
    )
    .map((card) => card.id);
}

/**
 * The column's rows and the offer after a snapshot, and how many cards that
 * ask something just arrived, which is what a chime is for.
 */
export function focusModeAfter(
  prev: Before,
  next: {
    cards: Card[];
    /** The cards now on the stack, held views left out. */
    onStack: readonly Card[];
    held: string[];
    on: boolean;
    /** The card shown before this snapshot, whose answer needs no chime. */
    shownId: string | undefined;
    /** Whether the stack held a card before this snapshot. */
    hadCard: boolean;
  },
): FocusModeStack & { asking: number } {
  const byId = new Map(next.cards.map((card) => [card.id, card]));
  if (!next.on) {
    const released = prev.focusHeldCardIds ?? [];
    const before = prev.focusOffer?.why === "off" ? prev.focusOffer.ids : [];
    const ids = (released.length > 0 ? released : before).filter((id) => byId.has(id));
    return {
      // Empty here, and the same array as before when nothing was held, so a
      // pass that changes nothing writes nothing (`applyHold`).
      focusHeldCardIds: next.held,
      focusAskedCardIds: [],
      focusOffer: ids.length > 0 ? { why: "off", ids } : null,
      focusPeek: null,
      asking: 0,
    };
  }
  const reaching = reachingStage(prev, next.cards);
  const wasHeld = new Set(prev.focusHeldCardIds);
  const waited = new Set(
    prev.cards.filter((card) => card.awaiting !== undefined).map((card) => card.id),
  );
  const answered = (card: Card) =>
    waited.has(card.id) && card.awaiting === undefined && card.id !== next.shownId;
  // Read from every card, not the stack: one the project focus holds back is
  // named once it comes onto the stack, when it no longer counts as arriving.
  const arrived = next.cards
    .filter(
      (card) =>
        !focusModeHolds(card) &&
        !card.minimized &&
        onStage(card) &&
        (reaching.has(card.id) || wasHeld.has(card.id) || answered(card)),
    )
    .map((card) => card.id);
  const onStack = new Set(next.onStack.map((card) => card.id));
  const stillAsking = (prev.focusAskedCardIds ?? []).filter((id) => {
    const card = byId.get(id);
    return card !== undefined && !focusModeHolds(card) && !card.minimized && onStage(card);
  });
  const offering =
    next.onStack.length === 0 &&
    next.held.length > 0 &&
    (next.hadCard || prev.focusOffer?.why === "finished");
  const peek = prev.focusPeek ?? null;
  return {
    focusPeek: next.onStack.some((card) => card.id === peek?.opened) ? peek : null,
    focusHeldCardIds: next.held,
    focusAskedCardIds: [...new Set([...stillAsking, ...arrived])],
    focusOffer: offering ? { why: "finished", ids: next.held } : null,
    asking: arrived.filter((id) => onStack.has(id)).length,
  };
}
