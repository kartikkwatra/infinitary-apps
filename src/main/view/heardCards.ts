import type { CardFile } from "@shared/cardFiles";
import type { Card, PastCard } from "@shared/cards";
import type { CoreInvokeChannel } from "@shared/ipc";
import type { TaskDetail } from "@shared/tasks";

/** A card or a record's card row, as far as its files go. */
type Carrying = { id: string; files?: readonly CardFile[] | undefined };

/** How many cards off the stack keep their files here; one past it is asked of the home again. */
const OFF_STACK_CARDS = 500;

/** The cards an answer other than the stack's list holds: one card, or a task record's card rows. */
function cardsIn(channel: CoreInvokeChannel, answer: unknown): readonly Carrying[] {
  if (!answer || typeof answer !== "object") return [];
  if (
    channel === "inf:cards:show" ||
    channel === "inf:cards:past" ||
    channel === "inf:cards:show-past"
  )
    return [answer as Card | PastCard];
  return channel === "inf:tasks:detail" ? ((answer as TaskDetail).cards ?? []) : [];
}

/**
 * The other Mac's cards as last heard, named here, before this Mac's approver
 * shapes them (`MacApprover.shown`): a window draws them shaped whether they
 * came in a push or in the list it reads at its start or after a reload, and
 * sees them shaped again when this Mac's standing changes (`again`).
 */
export class HeardCards {
  private cards: unknown;
  private pushes = 0;
  /** The files of cards the stack does not hold, by card, as the home last answered them. */
  private readonly offStack = new Map<string, readonly CardFile[]>();

  constructor(private readonly shown: (cards: unknown) => unknown) {}

  /** A push's cards: always the newest, so they become the cards heard. */
  pushed(cards: unknown): unknown {
    this.pushes += 1;
    this.keep(cards);
    return this.shown(cards);
  }

  /** Taken as a list read goes out, so its answer can tell whether a push overtook it. */
  reading(): number {
    return this.pushes;
  }

  /**
   * A list read's cards, shaped. They become the cards heard unless a push
   * arrived while the read was out, since that push is newer, as the
   * window's own stack keeps it (`readCardsAgain`).
   */
  listed(cards: unknown, reading: number): unknown {
    if (reading === this.pushes) this.keep(cards);
    return this.shown(cards);
  }

  /** The cards heard, shaped again; undefined before any came. */
  again(): unknown {
    return this.cards === undefined ? undefined : this.shown(this.cards);
  }

  /** An answer that holds cards outside the stack: a past card, or a task's record. */
  answered(channel: CoreInvokeChannel, answer: unknown): void {
    for (const { id, files } of cardsIn(channel, answer)) {
      this.offStack.delete(id);
      if (!files?.length || this.onStack(id)) continue;
      this.offStack.set(id, files);
      if (this.offStack.size > OFF_STACK_CARDS)
        this.offStack.delete(this.offStack.keys().next().value as string);
    }
  }

  /** The file a card carries under an id, as last heard; undefined when it carries none such. */
  file(cardId: string, fileId: string): CardFile | undefined {
    const card = this.onStack(cardId);
    const files = card ? card.files : this.offStack.get(cardId);
    return files?.find(({ id }) => id === fileId);
  }

  private onStack(cardId: string): Carrying | undefined {
    return this.stack().find(({ id }) => id === cardId);
  }

  private stack(): readonly Carrying[] {
    return Array.isArray(this.cards) ? this.cards : [];
  }

  private keep(cards: unknown): void {
    this.cards = cards;
    // A card on the stack is heard there alone, so one that leaves it again never answers with older files.
    if (this.offStack.size) for (const { id } of this.stack()) this.offStack.delete(id);
  }
}
