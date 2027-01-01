import type { Card, CardMessage } from "@shared/cards";
import type { ChangeEvent, ChangeOutcome } from "@shared/changePresses";
import * as m from "@shared/i18n/messages.generated";
import { retainCardReadingPlaces } from "../cards/cardReadingPlace";
import { noteMessageDrawn } from "../cards/drawnMessages";
import { requestAskedChime, requestCharacterNotice } from "../character/emoteSignal";
import { askThread } from "./askThread";
import { readCardsAgain } from "./cardsReadAgain";
import { focusMode } from "./focusMode";
import { pressesSoFar } from "./presses";
import {
  answeredBy,
  drawnCards,
  drawnPress,
  drawnThread,
  type EndedPress,
  type HomeLists,
  PRESS_WAIT_MS,
  type Press,
  type PressEvent,
  type Reading,
  stepLedger,
  type ThreadLine,
} from "./pressLedger";
import { linkNow, noteChange, sendWatched } from "./sentChanges";
import { heldEntryId, reconcileStack, shownEntry, stackOf } from "./stack";
import type { ShellGet, ShellSet, ShellState } from "./store";
import { typingInShownCard } from "./typingInCard";

/**
 * The window's drawn cards and threads (primitives/predicted-changes.md): the
 * press ledger (./pressLedger.ts) joined to the change door that tells of each
 * request (src/preload/changeDoor.ts) and to the store. Every list the home
 * sends or this window reads comes in through `applyCards` and `applyThread`,
 * and every press through `followChange`, so no control draws a change of its own.
 */
export type PredictionSlice = {
  /** The presses drawn over the home's lists, in the order sent. Window memory only. */
  presses: readonly Press[];
  /** The home's last cards while a press is drawn over them in `cards`; null while `cards` is that list itself. */
  homeCards: Card[] | null;
  /** The home's last thread of each card with a reply drawn under it in `threads`. */
  homeThreads: Record<string, ThreadLine[]>;
  /** Cards a refusal brought back behind the one being read: new until shown. */
  returnedCardIds: string[];
  /**
   * What became of a press whose own place is not on screen to say it: a
   * refused bring back, or with no card a change in a part of Settings since left.
   */
  pressNotice: { card: string | null; words: string } | null;
  dismissPressNotice: () => void;
  /** One change request left or settled (`FirstmateApi.changes`). */
  followChange: (event: ChangeEvent) => void;
  /** The home's own cards list: pushed, or read when `reading` says so. */
  applyCards: (cards: Card[], reading?: Reading) => void;
  /** The home's own thread of one card (`inf:cards:thread`): pushed, or read when `reading` says so. */
  applyThread: (cardId: string, messages: CardMessage[], reading?: Reading) => void;
  /** A reading a push already took the place of: it still says whether a lost press was made. */
  noteReading: (reading: Reading, heard: Heard) => void;
  /** Reads again what a lost answer left in doubt. */
  confirmLost: () => void;
  /** This window shows nothing of the first mate any more: its cards, threads and presses go. */
  forgetCards: () => void;
};

/** What a sender gets back: the answer, or that it was lost with the press still drawn. */
export type PressAnswer<T> =
  | { answer: T }
  /** `made` says whether a list showed it made, once the press has ended. */
  | { lost: true; made: Promise<boolean> };

type Heard = { cards?: Card[]; thread?: { cardId: string; messages: CardMessage[] } };

type SentEvent = Extract<ChangeEvent, { phase: "sent" }>;

type Sent = {
  outcome?: ChangeOutcome;
  /** Whether the window draws it. */
  drawn: boolean;
  /** Puts back what the press took from its field, once a lost press turns out not to have been made. */
  unconfirmed?: (() => void) | undefined;
  /** Whether a list showed it made; no for every other end. */
  made: Promise<boolean>;
  settle: (made: boolean) => void;
  /** The captain's presses counted as this one left. */
  pressesThen: number;
  /** One of several sent together, which brings no single card forward. */
  together: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

const sentRequests = new Map<number, Sent>();
/** Presses held until everything pressed together has left, so the stage moves once. */
let gathering: { event: SentEvent; at: number }[] | null = null;
/** Draws what gathered: set by the slice, which alone writes the store. */
let drawGathered: (sent: readonly { event: SentEvent; at: number }[]) => void = () => {};
let readings = 0;
let confirming = false;
/** An answer was lost while a confirming read was out, which cannot speak for it. */
let lostMeanwhile = false;
let confirmAgain: ReturnType<typeof setTimeout> | undefined;

/** Counts one reading as it is asked for (`Reading`). */
export function askingFor(of: Reading["of"]): Reading {
  readings += 1;
  return { of, asked: readings };
}

/** The home's own cards, whatever this window draws over them. */
export function homeCardsOf(s: Pick<ShellState, "cards" | "homeCards">): Card[] {
  return s.homeCards ?? s.cards;
}

/** The home's own thread of one card, or nothing while it has not been read. */
export function homeThreadOf(
  s: Pick<ShellState, "threads" | "homeThreads">,
  cardId: string,
): ThreadLine[] | undefined {
  return s.homeThreads[cardId] ?? s.threads[cardId];
}

/**
 * Sends one change request and answers as its caller would hear it, except
 * that a lost answer is no error while the press is drawn: it stays until a
 * reading settles it, and `unconfirmed` runs if it was never made.
 */
export async function sendPress<T>(
  send: () => Promise<T>,
  unconfirmed?: () => void,
): Promise<PressAnswer<T>> {
  const { answered, request } = sendWatched(send);
  const sent = request.id === undefined ? undefined : sentRequests.get(request.id);
  if (sent) sent.unconfirmed = unconfirmed;
  try {
    return { answer: await answered };
  } catch (error) {
    if (request.outcome !== "lost") throw error;
    if (sent?.drawn) return { lost: true, made: sent.made };
    throw new Error(m.phoneJoinUnconfirmed());
  }
}

/** Whether a press whose answer was lost may still put back what it took from its field. */
export function lostPressCarries({ presses }: Pick<ShellState, "presses">): boolean {
  return presses.some(
    (press) => press.state === "lost" && sentRequests.get(press.id)?.unconfirmed !== undefined,
  );
}

const cardPressIds = (presses: readonly Press[]): string =>
  presses.flatMap(({ id, intent }) => (intent.kind === "reply" ? [] : [id])).join();

const replyCards = (presses: readonly Press[]): string[] =>
  presses.flatMap(({ intent }) => (intent.kind === "reply" ? [intent.card] : []));

const keyedBy = <T>(values: Record<string, T>, keeps: (id: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(values).filter(([id]) => keeps(id)));

/** What this window keeps for each card, for the cards the home still has: a pressed card may come back. */
function keptFor(s: ShellState, homeCards: readonly Card[]): Partial<ShellState> {
  const cards = new Set(homeCards.map((card) => card.id));
  const has = (id: string) => cards.has(id);
  const held = new Set(s.records.map(heldEntryId));
  const hasEntry = (id: string) => cards.has(id) || held.has(id);
  return {
    pendingCardActions: keyedBy(s.pendingCardActions, has),
    cardActionErrors: keyedBy(s.cardActionErrors, has),
    cardAnswers: keyedBy(s.cardAnswers, has),
    reviewModelPicks: keyedBy(s.reviewModelPicks, has),
    buildSettings: keyedBy(s.buildSettings, has),
    allowPicks: keyedBy(s.allowPicks, has),
    unsentPicks: keyedBy(s.unsentPicks, has),
    broughtOver: keyedBy(s.broughtOver, has),
    cardDrags: keyedBy(s.cardDrags, hasEntry),
    menuReads: keyedBy(s.menuReads, hasEntry),
    closedThreadIds: s.closedThreadIds.filter(has),
    openedThreadIds: s.openedThreadIds.filter(has),
    requestColumns: keyedBy(s.requestColumns, hasEntry),
  };
}

/**
 * `holdOf` is handed in, not imported: the project focus it reads reaches the
 * store, which reads this file as it is built, so an import here would stop
 * every module that loads this file before the store.
 */
export function predictionSlice(
  set: ShellSet,
  get: ShellGet,
  holdOf: (s: ShellState) => (card: Card) => boolean,
): PredictionSlice {
  const homeOf = (s: ShellState, heard: Heard = {}): HomeLists => ({
    cards: heard.cards ?? homeCardsOf(s),
    threads: {
      // A thread asked for and not yet answered stands empty, which says nothing of its messages.
      ...keyedBy(s.threads, (id) => s.threadsLoaded[id] === true),
      ...s.homeThreads,
      ...(heard.thread ? { [heard.thread.cardId]: heard.thread.messages } : {}),
    },
  });

  /** The threads as drawn, for the cards whose own thread or replies moved. */
  const drawThreads = (
    s: ShellState,
    presses: readonly Press[],
    home: HomeLists,
    heard: Heard,
  ): Partial<ShellState> => {
    const waiting = new Set(replyCards(presses));
    const moved = new Set([
      ...replyCards(s.presses),
      ...waiting,
      ...(heard.thread ? [heard.thread.cardId] : []),
    ]);
    if (moved.size === 0) return {};
    const threads = { ...s.threads };
    const homeThreads: Record<string, ThreadLine[]> = {};
    const grown = new Set<string>();
    for (const cardId of moved) {
      const own = home.threads[cardId] as ThreadLine[] | undefined;
      if (!own) continue;
      const lines = drawnThread(cardId, own, presses);
      if (lines.length > (s.threads[cardId]?.length ?? 0)) grown.add(cardId);
      threads[cardId] = lines;
      if (waiting.has(cardId)) homeThreads[cardId] = own;
    }
    return {
      threads,
      homeThreads,
      ...(heard.thread
        ? { threadsLoaded: { ...s.threadsLoaded, [heard.thread.cardId]: true as const } }
        : {}),
      // A line joining a thread the captain collapsed opens it again (his FI3-1130 answers):
      // the author answered, or his own reply went, and either is read beside the card.
      ...(grown.size > 0
        ? { closedThreadIds: s.closedThreadIds.filter((id) => !grown.has(id)) }
        : {}),
    };
  };

  /** The one step: what happened moves the ledger, and the window draws its lists again. */
  const advance = (event: PressEvent, heard: Heard = {}): void => {
    const home = homeOf(get(), heard);
    const { presses, ended } = stepLedger(get().presses, event, home);
    if (heard.cards) retainCardReadingPlaces(new Set(heard.cards.map((card) => card.id)));
    for (const { press, end } of ended) {
      if (end !== "held" || press.intent.kind !== "reply") continue;
      // The home's own line takes the place of the one drawn at the press, with no second entrance.
      const line = answeredBy(press, home.threads[press.intent.card] ?? []);
      if (line) noteMessageDrawn(line.id);
    }
    const back = ended.filter(
      ({ press, end }) =>
        (end === "refused" || end === "unconfirmed") &&
        press.intent.kind !== "reply" &&
        press.intent.kind !== "seen" &&
        press.intent.kind !== "bringBack",
    );
    let noticed = 0;
    let asking = 0;
    set((s) => {
      const cards = home.cards as Card[];
      const drawn = drawnCards(cards, presses);
      const next: Partial<ShellState> = {
        presses,
        homeCards: drawn === cards ? null : cards,
        ...drawThreads(s, presses, home, heard),
      };
      if (!heard.cards && cardPressIds(s.presses) === cardPressIds(presses)) return next;
      const returning = new Set(back.map(({ press }) => press.intent.card));
      const reconciled = reconcileStack(
        s,
        // A card a refusal returns is no arrival, so it never takes the stage by its own claim.
        drawn.map((card) => (returning.has(card.id) ? { ...card, holdsPlace: undefined } : card)),
        holdOf(s),
        typingInShownCard(),
        focusMode.isOn(),
        returning,
      );
      noticed = reconciled.noticed;
      asking = reconciled.asking;
      const after = { ...s, ...reconciled.state, cards: drawn };
      const front = shownEntry(after)?.id;
      const onStack = new Set(stackOf(after).map((entry) => entry.id));
      const returned = [...new Set([...s.returnedCardIds, ...returning])].filter(
        (id) => id !== front && onStack.has(id),
      );
      return {
        ...next,
        ...(heard.cards ? keptFor({ ...s, ...next }, cards) : {}),
        cards: drawn,
        ...reconciled.state,
        returnedCardIds: returned,
        unreadCardIds: [...new Set([...reconciled.state.unreadCardIds, ...returned])],
      };
    });
    // A card landed behind the shown one: the character's notice pulse, a
    // side channel like the emotes - never shell state.
    if (noticed > 0) requestCharacterNotice();
    if (asking > 0) requestAskedChime();
    for (const one of ended) finish(one);
  };

  /** What an ended press leaves behind: nothing, unless it was not made. */
  const finish = ({ press, end }: EndedPress): void => {
    const sent = sentRequests.get(press.id);
    clearTimeout(sent?.timer);
    sent?.settle(end === "held");
    // A list may show a press before its answer comes: the answer still tells its sender what became of it.
    if (sent?.outcome) sentRequests.delete(press.id);
    const { intent } = press;
    if ((end !== "refused" && end !== "unconfirmed") || intent.kind === "seen") return;
    if (end === "unconfirmed") {
      const words = m.phoneJoinUnconfirmed();
      sent?.unconfirmed?.();
      if (intent.kind === "reply")
        set((s) => ({ replyErrors: { ...s.replyErrors, [intent.card]: words } }));
      else if (intent.kind === "bringBack") set({ pressNotice: { card: intent.card, words } });
      else set((s) => ({ cardActionErrors: { ...s.cardActionErrors, [intent.card]: words } }));
    }
    if (intent.kind === "reply" || intent.kind === "bringBack") return;
    if (!stackOf(get()).some((entry) => entry.id === intent.card)) return;
    // The card comes back in front, to say why, unless the captain went on to something else.
    if (sent && !sent.together && pressesSoFar() === sent.pressesThen)
      get().focusCard(intent.card, sent.pressesThen);
    else requestCharacterNotice();
  };

  /**
   * Lets an accepted press go once `PRESS_WAIT_MS` pass with no list showing
   * it. Its answer may have gone ahead of the very list that does, which a slow
   * link takes minutes to bring, so while one is on its way the wait starts over,
   * as it does while the window reads the cards again after a drop that ended
   * with no replay, until that read lands or fails.
   */
  const waitForList = (id: number, sent: Sent): void => {
    sent.timer = setTimeout(() => {
      const { cardsSnapshotLoaded, cardsReadFailed } = get();
      if (linkNow().behind || (!cardsSnapshotLoaded && !cardsReadFailed)) waitForList(id, sent);
      else advance({ kind: "waited", id });
    }, PRESS_WAIT_MS);
  };

  /** What an earlier press on these cards was answered with no longer stands once they are pressed or answered again. */
  const clearWords = (sent: readonly { event: SentEvent }[]): void => {
    const again = new Set(
      sent.flatMap(({ event: { press } }) => (!press || press.kind === "seen" ? [] : [press.card])),
    );
    if (again.size === 0) return;
    set((s) => ({
      cardActionErrors: keyedBy(s.cardActionErrors, (id) => !again.has(id)),
      pressNotice: s.pressNotice?.card && again.has(s.pressNotice.card) ? null : s.pressNotice,
    }));
  };

  const draw = (sent: readonly { event: SentEvent; at: number }[]): void => {
    clearWords(sent);
    const home = homeOf(get());
    const pressed: Press[] = [];
    for (const { event, at } of sent) {
      const press =
        event.press && drawnPress(event.press, event.id, at, home, [...get().presses, ...pressed]);
      if (!press) continue;
      const request = sentRequests.get(event.id);
      if (request) request.drawn = true;
      pressed.push(press);
    }
    if (pressed.length > 0) advance({ kind: "pressed", presses: pressed });
  };
  drawGathered = draw;

  return {
    presses: [],
    homeCards: null,
    homeThreads: {},
    returnedCardIds: [],
    pressNotice: null,
    dismissPressNotice: () => set({ pressNotice: null }),
    followChange: (event) => {
      noteChange(event);
      if (event.phase === "sent") {
        let settle: Sent["settle"] = () => {};
        const made = new Promise<boolean>((resolve) => {
          settle = resolve;
        });
        sentRequests.set(event.id, {
          drawn: false,
          made,
          settle,
          pressesThen: pressesSoFar(),
          together: gathering !== null,
        });
        const one = { event, at: Date.now() };
        if (gathering) gathering.push(one);
        else draw([one]);
        return;
      }
      const sent = sentRequests.get(event.id);
      if (!sent) return;
      sent.outcome = event.outcome;
      const waits = () => get().presses.some((press) => press.id === event.id);
      if (!waits()) {
        sentRequests.delete(event.id);
        return;
      }
      advance({ kind: "settled", id: event.id, outcome: event.outcome, readings });
      if (!waits()) return;
      if (event.outcome === "accepted") waitForList(event.id, sent);
      else get().confirmLost();
    },
    applyCards: (cards, reading) => advance({ kind: "heard", reading }, { cards }),
    applyThread: (cardId, messages, reading) =>
      advance({ kind: "heard", reading }, { thread: { cardId, messages } }),
    noteReading: (reading, heard) =>
      advance({ kind: "heard", reading, overtaken: homeOf(get(), heard) }),
    confirmLost: () => {
      const lost = get().presses.filter((press) => press.state === "lost");
      if (lost.length === 0) return;
      if (confirming) {
        lostMeanwhile = true;
        return;
      }
      confirming = true;
      clearTimeout(confirmAgain);
      const reads = [...new Set(replyCards(lost))].map((cardId) =>
        askThread(get, cardId, () => window.infinitary.cards.thread(cardId)),
      );
      if (cardPressIds(lost) !== "") reads.push(readCardsAgain(get));
      void Promise.allSettled(reads).then(() => {
        confirming = false;
        if (lostMeanwhile) {
          lostMeanwhile = false;
          get().confirmLost();
          return;
        }
        // Still out of reach, or behind an earlier press on the same card: asked again, so none waits for good.
        if (get().presses.some((press) => press.state === "lost"))
          confirmAgain = setTimeout(() => get().confirmLost(), PRESS_WAIT_MS);
      });
    },
    forgetCards: () => {
      for (const sent of sentRequests.values()) {
        clearTimeout(sent.timer);
        sent.settle(false);
      }
      sentRequests.clear();
      set({
        presses: [],
        homeCards: null,
        homeThreads: {},
        returnedCardIds: [],
        pressNotice: null,
        cards: [],
        threads: {},
        threadsLoaded: {},
        menuReads: {},
      });
    },
  };
}

/** Draws every press `send` makes in one move. */
export function pressTogether(send: () => void): void {
  if (gathering) {
    send();
    return;
  }
  const gathered: { event: SentEvent; at: number }[] = [];
  gathering = gathered;
  try {
    send();
  } finally {
    gathering = null;
    drawGathered(gathered);
  }
}
