import { type Card, compareStack, onStage, withoutMergeClosesLine } from "@shared/cards";
import {
  type CardEnded,
  endedCloseOf,
  endedCornerOf,
  endedLineOf,
  settledLineOf,
} from "@shared/endedCard";
import { withoutPlanStepsPanel } from "@shared/planStepsInBody";
import type { CardStore } from "../storage/cardStore";
import type { TaskService } from "../tasks/taskService";
import type { EndedDrafts, LeavingDraft } from "./cardDrafts";
import type { StackOrder } from "./stackRanks";

/**
 * What `close_card` adds when the captain had seen the card (INF-3071): it
 * stays in front of them, ended, with the reason the author gave.
 */
export const ENDED_STAYS =
  "The captain had seen it, so it stays on their screen marked ended, with your reason, until they close it.";

/** A card about to end: as the stage last showed it, undefined when it did not, and what the captain left on it. */
export type LeavingCard = { shown?: Card | undefined; draft?: LeavingDraft | undefined };

/** How an author ends a card: withdrawn with its reason, settled by the captain's reply, or put off by one. */
export type CardEnding = {
  by: "crewmate" | "firstmate";
  reason?: string | undefined;
  settled?: { reason?: string | undefined } | undefined;
  putOff?: Pick<CardEnded, "line" | "said"> | undefined;
};

const inFrontOf = (card: Card | undefined): boolean =>
  Boolean(card?.seen && onStage(card) && !card.minimized);

/**
 * Cards that ended while the captain had seen them, as the stage last showed
 * them, with how they ended: by their author (INF-3071), or a question by its
 * task's close (INF-18590); any other crew card a task's close takes down stays
 * for unsent entries alone. The record closed each one when it ended: nothing
 * reads them but the stack the views draw (`CardService.stack`), until the
 * captain closes one. Saved on the resolved row (`CardStore.markEnded`), so a
 * restart keeps them. This class is the one writer.
 *
 * What the captain entered on one and has not sent stays with it until they
 * send it or close it (`CardDrafts.stay`), so a card they put aside, or one
 * off the stage, stays for that too. Its author hears that such a card left,
 * as it hears of any other, so no agent can tell from an answer or a read that
 * something was entered: agents read `told`, never the whole set.
 */
export class EndedCards {
  private readonly cards = new Map<string, Card>();

  constructor(
    private readonly store: Pick<
      CardStore,
      "markEnded" | "cardsWithThread" | "listEnded" | "moveEnded" | "putOffOf"
    >,
    /** The open stack: its snapshot and its push. */
    private readonly open: {
      snapshot(): Card[];
      scheduleBroadcast(): void;
      /** The open cards a run card lists in their place (`RunCards`). */
      runCardRows?(): ReadonlySet<string>;
      /** An open card with what only the views draw on it, such as its author's own story (`TheirStories`). */
      drawn?(card: Card): Card;
    },
    /** The stack's order; by card priority and age alone when absent (`compareStack`). */
    private readonly order?: Pick<StackOrder, "sort">,
    /** What a captain's Close answers when the card stands in for a closing note, and what they left unsent on a card. */
    private readonly host?: {
      tasks: Pick<TaskService, "together">;
      captainResponded?: (card: Card, how: "close") => unknown;
      /** Absent, an ended card keeps no draft. */
      endedDrafts?: EndedDrafts;
    },
  ) {}

  /** The ended cards a restart finds: only resolved rows, so none is back on the stack. */
  restore(): void {
    for (const { card, ended } of this.store.listEnded()) {
      this.cards.set(card.id, { ...card, ended });
      this.regain(card.id);
    }
  }

  /** A put-off saved before ended cards kept their drafts holds the only copy, so its card still up takes it back. */
  private regain(id: string): void {
    const putOff = this.draftOf(id) ? undefined : this.store.putOffOf(id);
    const draft = putOff && this.host?.endedDrafts?.putOff(id, putOff);
    if (draft) this.host?.endedDrafts?.stay(draft);
  }

  get size(): number {
    return this.cards.size;
  }

  has(id: string): boolean {
    return this.cards.has(id);
  }

  get(id: string): Card | undefined {
    return this.cards.get(id);
  }

  /**
   * The ended cards as every reader in the crew sees them: one kept only for
   * unsent entries reads as gone, and one put aside after it ended reads as
   * if it still stood where it ended, since only unsent entries let it move.
   */
  readonly told = {
    has: (id: string): boolean => this.told.get(id) !== undefined,
    get: (id: string): Card | undefined => {
      const card = this.cards.get(id);
      if (!card || card.ended?.quiet) return undefined;
      const { minimized: _aside, ...inFront } = card;
      return inFront;
    },
  };

  /** The captain replied under an ended card, so its author knows it is still up and may answer there. */
  replied(id: string): void {
    const card = this.cards.get(id);
    if (!card?.ended?.quiet) return;
    const { quiet: _quiet, ...ended } = card.ended;
    this.store.markEnded(id, ended);
    this.cards.set(id, { ...card, ended });
  }

  /**
   * A card about to end, as the stage last showed it, with its draft: to
   * read before the write that resolves the card deletes both.
   */
  leaving(id: string): LeavingCard {
    return {
      shown: this.open.snapshot().find((card) => card.id === id),
      draft: this.draftOf(id),
    };
  }

  /** What a card holds of the captain's, as its ending or its move needs it. */
  draftOf(id: string): LeavingDraft | undefined {
    return this.host?.endedDrafts?.leaving(id);
  }

  /**
   * The captain puts an ended card aside or brings it back. One holding
   * nothing of theirs unsent never goes aside: nothing would bring them back
   * to it, and its Close costs nothing.
   */
  move(id: string, aside: boolean): void {
    const card = this.cards.get(id);
    if (!card || Boolean(card.minimized) === aside) return;
    if (aside && !this.draftOf(id)?.unsent) return;
    const { minimized: _was, ...rest } = card;
    this.store.moveEnded(id, aside);
    this.cards.set(id, aside ? { ...rest, minimized: true } : rest);
    this.open.scheduleBroadcast();
  }

  /**
   * The card as its author ends it: kept, ended, when the stage shows it and
   * the captain has seen it in this lifecycle, or when it holds what they
   * entered and have not sent (`draft`, from `leaving`); undefined for any
   * other, which leaves as before. Saved in the caller's write.
   * A card the captain's reply settled (`settled`, #454) says so in its line;
   * one it put off (`putOff`, INF-13176) says what brings it back, and stays
   * only when it was in front: its put-off keeps what was entered so far.
   */
  end(
    left: LeavingCard | undefined,
    { by, reason, settled, putOff }: CardEnding,
    at: number,
  ): Card | undefined {
    const why = (settled?.reason ?? reason)?.trim();
    const line = putOff ?? (settled && why ? settledLineOf(why) : endedLineOf(by, why));
    const ended = { by, ...(why ? { reason: why } : {}), at, ...line };
    const { shown, draft } = left ?? {};
    return this.keep({ shown, draft: putOff && !inFrontOf(shown) ? undefined : draft }, ended);
  }

  /**
   * A card its task's close took down, with the line that says what ended it:
   * a question by the same rule, and any other (`only`) for unsent entries
   * alone, wherever it stood.
   */
  endWithTask(
    left: LeavingCard,
    at: number,
    line: Pick<CardEnded, "line" | "said">,
    only?: "unsent",
  ): Card | undefined {
    return this.keep(left, { by: "host", at, ...line }, only);
  }

  /** The one keep rule. The draft goes back only after the row is marked ended, which is what its writer takes. */
  private keep({ shown, draft }: LeavingCard, ended: CardEnded, only?: "unsent"): Card | undefined {
    if (!shown) return undefined;
    const kept =
      !only && inFrontOf(shown)
        ? { ...shown, ended }
        : draft?.unsent
          ? { ...shown, ended: { ...ended, quiet: true as const } }
          : undefined;
    this.store.markEnded(shown.id, kept?.ended);
    if (kept && draft) this.host?.endedDrafts?.stay(draft);
    return kept;
  }

  /** The card stands in for its task's closing note, which would have answered the captain's message (`answering`). */
  standIn(id: string, answering: boolean): void {
    const card = this.cards.get(id);
    if (!card?.ended) return;
    const ended = {
      ...card.ended,
      note: true as const,
      ...(answering ? { answers: true as const } : {}),
    };
    this.store.markEnded(id, ended);
    this.cards.set(id, { ...card, ended });
    this.open.scheduleBroadcast();
  }

  /** A view drew the ending of a card standing in for a closing note; false for any other update, or one already read. */
  noteRead(id: string, lifecycleId: string, updateId: string): boolean {
    const card = this.cards.get(id);
    if (!card?.ended?.note || card.ended.read || card.lifecycleId !== lifecycleId) return false;
    if (updateId !== endingUpdate(card.ended)) return false;
    const ended = { ...card.ended, read: true as const };
    this.store.markEnded(id, ended);
    this.cards.set(id, { ...card, ended });
    this.open.scheduleBroadcast();
    return true;
  }

  /** The cards standing in for a closing note that answers the captain's message, each shaped as the note it stands in for. */
  answers(): Card[] {
    return [...this.cards.values()].flatMap((card) =>
      card.ended?.answers ? [{ ...card, answering: true, actions: [] }] : [],
    );
  }

  hold(id: string, kept: Card | undefined): void {
    if (kept) {
      this.cards.set(id, kept);
      this.host?.endedDrafts?.ended(id);
    } else this.cards.delete(id);
    this.open.scheduleBroadcast();
  }

  /**
   * The stack the views draw, and only they: the stage's snapshot, which
   * every reader in the crew reads, less the cards a run card lists, with
   * what only the views draw (`open.drawn`), and the ended cards in their
   * places, each saying whether its thread holds a line (`Card.hasThread`).
   */
  stack(): Card[] {
    const rows = this.open.runCardRows?.();
    const snapshot = this.open.snapshot();
    const listed = rows?.size ? snapshot.filter((card) => !rows.has(card.id)) : snapshot;
    const open = listed.map((card) => this.open.drawn?.(card) ?? card);
    if (this.cards.size === 0) return this.withThreadMarks(open);
    const all = this.withThreadMarks([...open, ...[...this.cards.values()].map(endedView)]);
    return this.order ? this.order.sort(all) : all.sort(compareStack);
  }

  private withThreadMarks(cards: Card[]): Card[] {
    if (cards.length === 0) return cards;
    const threads = this.store.cardsWithThread(cards.map((card) => card.id));
    return cards.map((card) => ({ ...card, hasThread: threads.has(card.id) }));
  }

  /** The ended cards as they ended, for the order the stack draws them in. */
  values(): IterableIterator<Card> {
    return this.cards.values();
  }

  /**
   * The captain closes an ended card: it leaves the stack and tells nobody,
   * since the record closed it when it ended. A card put back on
   * the stack under the same id leaves the ended ones the same way
   * (`CardService.placed`). False for a card that is not ended.
   */
  close(id: string): boolean {
    if (!this.cards.delete(id)) return false;
    this.store.markEnded(id, undefined);
    this.open.scheduleBroadcast();
    return true;
  }

  /** The captain presses Close on an ended card; one in a closing note's place answers its message, as Got it does. */
  closedByCaptain(id: string): boolean {
    const answer = this.answers().find((card) => card.id === id);
    const close = () => {
      if (!this.close(id)) return false;
      if (answer) this.host?.captainResponded?.(answer, "close");
      return true;
    };
    return this.host ? this.host.tasks.together(close) : close();
  }

  /**
   * The captain's minus: Close, since nothing on an ended card can wait (INF-3071), but never
   * for what they left unsent: that goes aside, and Close alone ends it. False for a card that
   * has not ended.
   */
  leftByCaptain(id: string): boolean {
    if (!this.has(id) || !this.draftOf(id)?.unsent) return this.closedByCaptain(id);
    this.move(id, true);
    return true;
  }

  /** A task's ended cards leave the stack with its rows. */
  drop(taskId: string): void {
    for (const [id, card] of this.cards) if (card.taskId === taskId) this.close(id);
  }
}

/**
 * An ended card as the stack draws it: as the captain last saw it, put aside
 * when they had put it there, with no
 * actions, no hold, update or merge parts to act on, no line saying what a
 * merge would do, no steps of a plan to do, and one Close, as a note's button
 * and in the corner. What its Close answers stays the core's own. The ending
 * of one standing in for a closing note is an update to read, as the note was;
 * any other ended card has nothing new on it.
 */
function endedView(card: Card): Card {
  const {
    awaiting: _awaiting,
    sentBackAt: _sentBackAt,
    changes: _changes,
    answerDone: _answerDone,
    requiredActions: _requiredActions,
    afterMerge: _afterMerge,
    currentUpdateId: _currentUpdateId,
    currentUpdateSeen: _currentUpdateSeen,
    ended,
    ...rest
  } = card;
  return {
    ...rest,
    ...(ended ? { ended: drawnEnding(ended) } : {}),
    ...(ended?.note
      ? { currentUpdateId: endingUpdate(ended), currentUpdateSeen: ended.read === true }
      : { currentUpdateSeen: true }),
    body: withoutPlanStepsPanel(withoutMergeClosesLine(rest.body)),
    actions: [],
    corner: endedCornerOf(),
    noteDone: endedCloseOf(),
    seen: true,
  };
}

function drawnEnding({
  answers: _answers,
  read: _read,
  quiet: _quiet,
  ...ended
}: CardEnded): CardEnded {
  return ended;
}

/** The ending's own update id, which no update released before it carries. */
const endingUpdate = (ended: CardEnded): string => `ended-${ended.at}`;
