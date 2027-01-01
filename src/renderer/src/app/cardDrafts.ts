import { CARD_DRAFTS, draftUnsent } from "@shared/cardDrafts";
import type { Card } from "@shared/cards";
import { fillShownBodies } from "../cards/draftFill";
import { changesOff, isView } from "../devices/viewWords";
import { ReadRound, windowReads } from "../plugins/reads/oneTime";
import { homeTakesBuildMenu } from "./buildSettings";
import { type DraftBase, type DraftLocal, DraftSync, withDraftAnswers } from "./draftSync";
import { homeCardsOf } from "./predictedCards";
import { homeTakesReviewModels } from "./reviewModelPicks";
import { withoutKey } from "./stack";
import type { ShellGet, ShellSet, ShellState } from "./store";
import { forgetTaken, markTaken } from "./takenDrafts";

// This window's side of each open card's draft, wired to the window API and
// the shell's store; the rules are ./draftSync.ts's (docs/card-authoring.md,
// "Unsent picks follow you").

const BASE_PREFIX = "infinitary.cardDraftBase.";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A saved base as `DraftSync` keeps it; anything else in its place reads as none. */
function isBase(value: unknown): value is DraftBase {
  if (!value || typeof value !== "object") return false;
  const base = value as Partial<DraftBase>;
  return (
    Number.isSafeInteger(base.revision) &&
    (base.lifecycle === undefined || typeof base.lifecycle === "string") &&
    !!base.parts &&
    typeof base.parts === "object" &&
    Object.values(base.parts).every((revision) => Number.isSafeInteger(revision))
  );
}

/** Whether the card's own field holds focus in a focused window: its words are being typed. */
function typingReply(cardId: string): boolean {
  if (typeof document === "undefined" || !document.hasFocus()) return false;
  const active = document.activeElement;
  return active?.closest?.(`[data-card-reply="${CSS.escape(cardId)}"]`) != null;
}

const localOf = (state: ShellState, cardId: string): DraftLocal => ({
  answers: state.cardAnswers[cardId]?.answers ?? null,
  pageSet: state.cardAnswers[cardId]?.pageSet,
  words: state.replyDrafts[cardId] ?? null,
  notes: state.replyNotes[cardId] ?? null,
  reviewModel: homeTakesReviewModels(state.thisMac)
    ? (state.reviewModelPicks[cardId] ?? null)
    : undefined,
  buildSettings: homeTakesBuildMenu(state.thisMac)
    ? (state.buildSettings[cardId] ?? null)
    : undefined,
  allow: state.allowPicks[cardId] ?? null,
});

/**
 * Whether an ended card holds something the captain has not sent, so that its
 * minus and Put every card aside put it aside: Close would delete the picks
 * (docs/card-authoring.md, "What you left on a card that ended"). The count
 * is there only where the first mate's computer keeps it; words and notes
 * read from this window at once.
 */
export function endedUnsent(
  state: Pick<ShellState, "unsentPicks" | "replyDrafts" | "replyNotes">,
  card: Card,
): boolean {
  return (
    card.ended !== undefined &&
    draftUnsent({
      unsentPicks: state.unsentPicks[card.id],
      words: state.replyDrafts[card.id] ?? "",
      notes: state.replyNotes[card.id] ?? [],
    })
  );
}

let running: DraftSync | null = null;

/**
 * Runs `leave` once every change here is with the first mate's computer, so what is unsent counts
 * a pick made a moment ago. With none on its way it runs before this returns: a press drawn
 * together with others must leave with them (./predictedCards.ts, `pressTogether`).
 */
export function onceDraftsSettle(leave: () => Promise<void>): Promise<void> {
  return !running || running.settled ? leave() : running.settle().then(leave);
}

/**
 * Starts this window's side of the drafts: reads them now and at each
 * welcome, follows every change here and every live frame, and lets a card
 * that left the stack go.
 */
export function startCardDrafts(
  get: ShellGet,
  set: ShellSet,
  subscribe: (listener: (state: ShellState, previous: ShellState) => void) => () => void,
): DraftSync | null {
  const cards = window.infinitary.cards;
  const read = cards.drafts;
  const send = cards.draft;
  if (!read || !send || !cards.onDraft) return null;
  // Another window's words that arrived while the card's field was being
  // typed in, with the words they arrived over; they show once typing stops,
  // unless the captain typed on since.
  const waitingWords = new Map<string, { words: string; over: string | undefined }>();
  const sync = new DraftSync({
    local: (cardId) => localOf(get(), cardId),
    lifecycle: (cardId) => {
      const card = homeCardsOf(get()).find((shown) => shown.id === cardId);
      return card ? (card.lifecycleId ?? null) : undefined;
    },
    ended: (cardId) =>
      homeCardsOf(get()).some((listed) => listed.id === cardId && listed.ended !== undefined),
    unsentPicks: (cardId, picks) => {
      if (get().unsentPicks[cardId] === picks) return;
      set((s) => ({
        unsentPicks:
          picks === undefined
            ? withoutKey(s.unsentPicks, cardId)
            : { ...s.unsentPicks, [cardId]: picks },
      }));
    },
    broughtOver: (cardId, names) => {
      const held = get().broughtOver[cardId] ?? [];
      if (held.length === names.length && held.every((name, at) => name === names[at])) return;
      set((s) => ({
        broughtOver:
          names.length === 0
            ? withoutKey(s.broughtOver, cardId)
            : { ...s.broughtOver, [cardId]: [...names] },
      }));
    },
    apply: (cardId, parts) => {
      const filled = parts.answers ? fillShownBodies(cardId, parts.answers) : false;
      const typing = parts.words !== undefined && typingReply(cardId);
      if (parts.words !== undefined) {
        if (typing)
          waitingWords.set(cardId, { words: parts.words, over: get().replyDrafts[cardId] });
        else waitingWords.delete(cardId);
      }
      markTaken(cardId, {
        ...(parts.words !== undefined && !typing ? { words: parts.words } : {}),
        ...(parts.notes ? { notes: parts.notes } : {}),
      });
      // A body on screen skips a value it does not offer, such as a revised
      // card's new option while the earlier body still shows, so the answers
      // here take the draft even when a body took it: a body born later
      // starts from them instead of the stale pick. A preview's setting stays
      // out, since a preview that refuses it keeps and reads back its own.
      const kept = parts.answers && (filled ? parts.answers.filter((a) => !a.json) : parts.answers);
      set((s) => ({
        ...(kept?.length
          ? {
              cardAnswers: {
                ...s.cardAnswers,
                [cardId]: withDraftAnswers(s.cardAnswers[cardId], kept),
              },
            }
          : {}),
        ...(parts.words !== undefined && !typing
          ? { replyDrafts: { ...s.replyDrafts, [cardId]: parts.words } }
          : {}),
        ...(parts.notes
          ? {
              replyNotes: parts.notes.length
                ? { ...s.replyNotes, [cardId]: parts.notes }
                : withoutKey(s.replyNotes, cardId),
            }
          : {}),
        // A window whose home reads no pick draws no menu, so it keeps none.
        ...(parts.reviewModel !== undefined && homeTakesReviewModels(s.thisMac)
          ? {
              reviewModelPicks: parts.reviewModel
                ? { ...s.reviewModelPicks, [cardId]: parts.reviewModel }
                : withoutKey(s.reviewModelPicks, cardId),
            }
          : {}),
        ...(parts.buildSettings !== undefined && homeTakesBuildMenu(s.thisMac)
          ? {
              buildSettings: parts.buildSettings
                ? { ...s.buildSettings, [cardId]: parts.buildSettings }
                : withoutKey(s.buildSettings, cardId),
            }
          : {}),
        ...(parts.allow !== undefined
          ? {
              allowPicks: parts.allow
                ? { ...s.allowPicks, [cardId]: parts.allow }
                : withoutKey(s.allowPicks, cardId),
            }
          : {}),
      }));
    },
    send: (cardId, change) => send(cardId, change),
    canSend: () => !changesOff(get().thisMac),
    loadBase: (cardId) => {
      try {
        const saved: unknown = JSON.parse(storage()?.getItem(BASE_PREFIX + cardId) ?? "null");
        return isBase(saved) ? saved : null;
      } catch {
        return null;
      }
    },
    saveBase: (cardId, base) => {
      try {
        if (base === null) storage()?.removeItem(BASE_PREFIX + cardId);
        else storage()?.setItem(BASE_PREFIX + cardId, JSON.stringify(base));
      } catch {
        // Full or refused storage: a restart then lets the other windows' picks win.
      }
    },
    later: (run, ms) => setTimeout(run, ms),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  // A view knows from its home's welcome (docs/view.md, "What the cards there read"); the first
  // mate's own computer asks its own first mate, which a command an earlier version started may run.
  const homeKeepsDrafts = async (): Promise<boolean> => {
    const mac = get().thisMac;
    if (isView(mac)) return mac.cardDrafts === true;
    return (await window.infinitary.app.healthcheck()).changes?.includes(CARD_DRAFTS) ?? false;
  };
  // Read only over a loaded stack, so each card's opening is known when its draft is taken.
  const readAll = async (round = new ReadRound()) => {
    if (!get().cardsSnapshotLoaded) return;
    try {
      if (!(await homeKeepsDrafts())) return;
      const drafts = await round.ask("inf:cards:drafts", [], read);
      const s = get();
      sync.welcome(drafts, [
        ...homeCardsOf(s).map((card) => card.id),
        ...Object.keys(s.cardAnswers),
        ...Object.keys(s.replyDrafts),
        ...Object.keys(s.replyNotes),
        ...Object.keys(s.reviewModelPicks),
        ...Object.keys(s.buildSettings),
        ...Object.keys(s.allowPicks),
      ]);
    } catch {
      // Out of reach: read again at the next welcome.
    }
  };
  const settleWords = () => {
    for (const [cardId, waiting] of waitingWords) {
      if (typingReply(cardId)) continue;
      waitingWords.delete(cardId);
      if (get().replyDrafts[cardId] !== waiting.over) continue;
      markTaken(cardId, { words: waiting.words });
      set((s) => ({ replyDrafts: { ...s.replyDrafts, [cardId]: waiting.words } }));
    }
  };
  if (typeof document !== "undefined" && typeof window.addEventListener === "function") {
    // Focus leaves on the next turn, once the next element holds it.
    document.addEventListener("focusout", () => setTimeout(settleWords, 0));
    window.addEventListener("blur", settleWords);
  }
  cards.onDraft((draft) => sync.heardLive(draft));
  // The opening each card's draft here belongs to; a card seen before this
  // run reads it from what this window kept of its draft.
  const openings = new Map<string, string | null>();
  const knownOpening = (cardId: string): string | null | undefined => {
    if (openings.has(cardId)) return openings.get(cardId);
    try {
      const saved: unknown = JSON.parse(storage()?.getItem(BASE_PREFIX + cardId) ?? "null");
      return isBase(saved) ? (saved.lifecycle ?? null) : undefined;
    } catch {
      return undefined;
    }
  };
  subscribe((state, previous) => {
    let reread = false;
    for (const cardId of new Set([
      ...Object.keys(state.cardAnswers),
      ...Object.keys(previous.cardAnswers),
      ...Object.keys(state.replyDrafts),
      ...Object.keys(previous.replyDrafts),
      ...Object.keys(state.replyNotes),
      ...Object.keys(previous.replyNotes),
      ...Object.keys(state.reviewModelPicks),
      ...Object.keys(previous.reviewModelPicks),
      ...Object.keys(state.buildSettings),
      ...Object.keys(previous.buildSettings),
      ...Object.keys(state.allowPicks),
      ...Object.keys(previous.allowPicks),
    ])) {
      if (
        state.cardAnswers[cardId] === previous.cardAnswers[cardId] &&
        state.replyDrafts[cardId] === previous.replyDrafts[cardId] &&
        state.replyNotes[cardId] === previous.replyNotes[cardId] &&
        state.reviewModelPicks[cardId] === previous.reviewModelPicks[cardId] &&
        state.buildSettings[cardId] === previous.buildSettings[cardId] &&
        state.allowPicks[cardId] === previous.allowPicks[cardId]
      )
        continue;
      sync.changed(cardId, localOf(previous, cardId), localOf(state, cardId));
    }
    // The home's list, not the drawn one: a card pressed away keeps its draft until the home has it.
    const [listed, listedBefore] = [homeCardsOf(state), homeCardsOf(previous)];
    if (listed !== listedBefore) {
      // A card that left lets its draft here go; one opened anew under the
      // same id, now or before this window started, also drops the picks,
      // words and notes this window held for its earlier opening, before
      // its body draws.
      const present = new Set(listed.map((card) => card.id));
      for (const card of listedBefore)
        if (!present.has(card.id)) {
          sync.forget(card.id);
          waitingWords.delete(card.id);
          forgetTaken(card.id);
        }
      const anew: string[] = [];
      const before = new Map(listedBefore.map((card) => [card.id, card.lifecycleId ?? null]));
      let arrived = false;
      for (const card of listed) {
        const opening = card.lifecycleId ?? null;
        const known = knownOpening(card.id);
        openings.set(card.id, opening);
        if (known !== undefined && known !== opening) anew.push(card.id);
        if (before.get(card.id) !== opening) arrived = true;
      }
      for (const cardId of anew) {
        sync.forget(cardId);
        waitingWords.delete(cardId);
        forgetTaken(cardId);
      }
      if (anew.length > 0)
        set((s) => ({
          cardAnswers: anew.reduce((left, id) => withoutKey(left, id), s.cardAnswers),
          replyDrafts: anew.reduce((left, id) => withoutKey(left, id), s.replyDrafts),
          replyNotes: anew.reduce((left, id) => withoutKey(left, id), s.replyNotes),
          reviewModelPicks: anew.reduce((left, id) => withoutKey(left, id), s.reviewModelPicks),
          unsentPicks: anew.reduce((left, id) => withoutKey(left, id), s.unsentPicks),
          broughtOver: anew.reduce((left, id) => withoutKey(left, id), s.broughtOver),
          buildSettings: anew.reduce((left, id) => withoutKey(left, id), s.buildSettings),
          allowPicks: anew.reduce((left, id) => withoutKey(left, id), s.allowPicks),
        }));
      // A card or opening the stack now holds may have a draft this window
      // heard before it knew the card, or never read.
      if (arrived) reread = true;
    }
    if (state.cardsSnapshotLoaded && !previous.cardsSnapshotLoaded) reread = true;
    if (reread) void readAll();
  });
  windowReads.follow(readAll);
  void readAll();
  running = sync;
  return sync;
}
