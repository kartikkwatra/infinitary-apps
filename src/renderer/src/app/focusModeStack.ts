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

type Before = Partial<FocusModeStack> & { cards: Card[]; cardsSeeded: boolean };

/**
 * The cards focus mode holds in this snapshot. Only an arrival is taken: a
 * card the window already had, put aside or away with its author included,
 * comes back as it would with focus off.
 */
export function heldByFocusMode(prev: Before, cards: Card[], on: boolean): string[] {
  if (!on) return [];
  const known = new Set(prev.cards.map((card) => card.id));
  const held = new Set(prev.focusHeldCardIds);
  return cards
    .filter(
      (card) =>
        focusModeHolds(card) && (held.has(card.id) || (prev.cardsSeeded && !known.has(card.id))),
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
      focusHeldCardIds: [],
      focusAskedCardIds: [],
      focusOffer: ids.length > 0 ? { why: "off", ids } : null,
      focusPeek: null,
      asking: 0,
    };
  }
  const known = new Set(prev.cards.map((card) => card.id));
  const wasHeld = new Set(prev.focusHeldCardIds);
  const arrived = prev.cardsSeeded
    ? next.onStack
        .filter((card) => !focusModeHolds(card) && (!known.has(card.id) || wasHeld.has(card.id)))
        .map((card) => card.id)
    : [];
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
    asking: arrived.length,
  };
}
