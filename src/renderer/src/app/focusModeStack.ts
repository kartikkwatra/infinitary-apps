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
  /** Cards that ask nothing, new or already open when focus came on: off the stack. */
  focusHeldCardIds: string[];
  /** Notes kept on the stack until read: an author's answer, and a card a refused press brought back. */
  focusKeptCardIds: string[];
  /** Cards that ask something and arrived while on, in the order they came. */
  focusAskedCardIds: string[];
  focusOffer: FocusOffer | null;
};

export const NO_FOCUS_MODE: FocusModeStack = {
  focusHeldCardIds: [],
  focusKeptCardIds: [],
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

/** The cards whose author's answer this snapshot brings. */
function answeredIn(prev: Before, cards: Card[]): Set<string> {
  const waited = new Set(
    prev.cards.filter((card) => card.awaiting !== undefined).map((card) => card.id),
  );
  return new Set(
    cards
      .filter((card) => waited.has(card.id) && card.awaiting === undefined)
      .map((card) => card.id),
  );
}

/**
 * The notes that stay on the stack until the captain has read them. Held, an
 * answer to their own words or the reason a press was refused would reach
 * nobody.
 */
export function keptByFocusMode(
  prev: Before & { unreadCardIds: readonly string[] },
  cards: Card[],
  on: boolean,
): string[] {
  if (!on) return [];
  const before = new Set(prev.focusKeptCardIds);
  const unread = new Set(prev.unreadCardIds);
  const answered = answeredIn(prev, cards);
  return cards
    .filter(
      ({ id }) => answered.has(id) || prev.returning?.has(id) || (before.has(id) && unread.has(id)),
    )
    .map((card) => card.id);
}

/**
 * The cards focus mode holds in this snapshot: every card on the stage that
 * asks nothing, whenever it came, so the list, the pager and the focus column
 * name only what waits on the captain. What they are reading stays, with the
 * card a peek goes back to, a card waiting for its author's answer, and the
 * ones `keptByFocusMode` names.
 */
export function heldByFocusMode(
  prev: Before,
  cards: Card[],
  next: {
    on: boolean;
    kept: readonly string[];
    /** The entry in front before this snapshot. */
    frontId: string | undefined;
    holdsBack: (card: Card) => boolean;
  },
): string[] {
  if (!next.on) return [];
  const reaching = reachingStage(prev, cards);
  const held = new Set(prev.focusHeldCardIds);
  const peek = prev.focusPeek;
  const stays = new Set([
    ...next.kept,
    next.frontId,
    ...(peek && peek.opened === next.frontId ? [peek.from] : []),
  ]);
  return cards
    .filter((card) => {
      if (!focusModeHolds(card) || !onStage(card) || card.awaiting !== undefined) return false;
      if (held.has(card.id) || reaching.has(card.id)) return true;
      // One put aside is off the stack already, and one the project focus
      // holds back is counted once that lets it through.
      return !stays.has(card.id) && !card.minimized && !next.holdsBack(card);
    })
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
    kept: string[];
    /** Cards marked new after this snapshot. */
    unread: readonly string[];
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
    // Only news is listed: a note read before focus came on is back on the stack, unannounced.
    const ids = (
      released.length > 0 ? released.filter((id) => next.unread.includes(id)) : before
    ).filter((id) => byId.has(id));
    return {
      // Empty here, and the same array as before when nothing was held, so a
      // pass that changes nothing writes nothing (`applyHold`).
      focusHeldCardIds: next.held,
      focusKeptCardIds: next.kept,
      focusAskedCardIds: [],
      focusOffer: ids.length > 0 ? { why: "off", ids } : null,
      focusPeek: null,
      asking: 0,
    };
  }
  const reaching = reachingStage(prev, next.cards);
  const wasHeld = new Set(prev.focusHeldCardIds);
  const answers = answeredIn(prev, next.cards);
  const answered = (card: Card) => answers.has(card.id) && card.id !== next.shownId;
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
    // Opened with notes alone, the window offers them too, rather than an empty stage.
    (next.hadCard || !prev.cardsSeeded || prev.focusOffer?.why === "finished");
  const peek = prev.focusPeek ?? null;
  return {
    focusPeek: next.onStack.some((card) => card.id === peek?.opened) ? peek : null,
    focusHeldCardIds: next.held,
    focusKeptCardIds: next.kept,
    focusAskedCardIds: [...new Set([...stillAsking, ...arrived])],
    focusOffer: offering ? { why: "finished", ids: next.held } : null,
    asking: arrived.filter((id) => onStack.has(id)).length,
  };
}
