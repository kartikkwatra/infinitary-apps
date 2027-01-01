import type { Card } from "@shared/cards";
import type { CardNotice } from "./notifications";

/** A card-worthy moment on its way to the phone: its card and whether it was new or an answer. */
type Held = Pick<CardNotice, "kind" | "cardId">;

/**
 * The phone's notices held while someone is at a computer that shows this
 * first mate (INF-7038's plan, Part 2; docs/phone-push.md, "When the
 * computer sends"). A moment goes with its broadcast when nobody is;
 * otherwise it waits until the last word that someone is there ends, then
 * each goes as its own push, oldest first, in its card's words at that time.
 * A moment whose card was seen or left the stage is dropped. Held moments
 * live in memory only.
 */
export class PhoneHold {
  private held: Held[] = [];

  constructor(
    private readonly options: {
      someoneHere: () => boolean;
      send: (notice: CardNotice) => void;
      /**
       * The stack the views draw, as it stands now. A read reaches the next broadcast up to 60 ms
       * later (`CardBroadcast`), and its reader can leave sooner.
       */
      stack: () => readonly Card[];
      /** The card's words for `kind` now (`noticeFor`). */
      words: (card: Card, kind: CardNotice["kind"]) => CardNotice;
      /** Whether a phone no longer needs a card's notice (`withdrawable`). */
      done: (card: Card | undefined) => boolean;
    },
  ) {}

  /** Takes one moment of the broadcast `observe` is told of next. */
  offer(notice: CardNotice): void {
    // A card held as new and then replied to keeps its place, as its newer moment.
    const at = this.held.findIndex((held) => held.cardId === notice.cardId);
    const held = { kind: notice.kind, cardId: notice.cardId };
    if (at >= 0) this.held[at] = held;
    else this.held.push(held);
  }

  /** Each cards broadcast, after the notifier offered its moments. */
  observe(cards: readonly Card[]): void {
    const now = byId(cards);
    this.held = this.held.filter((held) => !this.options.done(now.get(held.cardId)));
    if (!this.options.someoneHere()) this.left();
  }

  /** The last word that someone is at a computer ended. */
  left(): void {
    const held = this.held;
    if (held.length === 0) return;
    this.held = [];
    const now = byId(this.options.stack());
    for (const { kind, cardId } of held) {
      const card = now.get(cardId);
      if (card && !this.options.done(card)) this.options.send(this.options.words(card, kind));
    }
  }
}

const byId = (cards: readonly Card[]) => new Map(cards.map((card) => [card.id, card]));
