import { CARDS_DELTA, CARDS_DELTA_CHANNEL } from "@shared/cardChanges";
import { channelIn, type Spelling } from "@shared/codeNames";
import { contractChange } from "./contractChanges";
import type { JournalEntry } from "./journal";

/** A view that lists it is sent only the cards that changed (`cards-delta.md`). */
export const CARDS_DELTA_CHANGE = contractChange(CARDS_DELTA);

const CARDS = "inf:cards";

const frameHead = (seq: number, channel: string) =>
  `{"t":"push","seq":${seq},"channel":${JSON.stringify(channel)},"payload":`;

/** What changed since the card push before, for the views that hold that one. */
export type CardChange = {
  /** The number of the card push the change is from. */
  baseSeq: number;
  /** A card push of the changed cards alone, projected for a device as the whole list would be. */
  upserts: JournalEntry;
  /** Those cards, as the push was given them. */
  cards: unknown[];
  /** Every card's id, in order, as JSON. */
  ids: string;
};

/**
 * Each card push of one run as its frame and as what it changes. The core
 * composes every card anew for each push, so a card changed when the text it
 * is written as did.
 */
export class CardDeltas {
  private last: { seq: number; texts: Map<string, string> } | undefined;

  /** Writes one card push: its whole frame for `seq`, then what it changes. */
  next(payload: unknown): { frame: (seq: number) => string; change: () => CardChange | undefined } {
    const cards = Array.isArray(payload) ? payload : [];
    const texts = cards.map((card) => JSON.stringify(card) ?? "null");
    const whole = Array.isArray(payload) ? `[${texts.join(",")}]` : JSON.stringify(payload);
    let seq = 0;
    return {
      frame: (numbered) => {
        seq = numbered;
        return `${frameHead(seq, CARDS)}${whole}}`;
      },
      change: () => {
        const before = this.last;
        const byId = new Map<string, string>();
        cards.forEach((card, n) => {
          const id = (card as { id?: unknown } | null)?.id;
          if (typeof id === "string" && id) byId.set(id, texts[n] as string);
        });
        // A list whose ids do not name each card once cannot be told by id.
        const named = Array.isArray(payload) && byId.size === cards.length;
        this.last = named ? { seq, texts: byId } : undefined;
        if (!named || !before) return undefined;
        const ids = [...byId.keys()];
        const changed = ids.flatMap((id, n) => (before.texts.get(id) === texts[n] ? [] : [n]));
        return {
          baseSeq: before.seq,
          upserts: {
            seq,
            channel: CARDS,
            frame: `${frameHead(seq, CARDS)}[${changed.map((n) => texts[n]).join(",")}]}`,
          },
          cards: changed.map((n) => cards[n]),
          ids: JSON.stringify(ids),
        };
      },
    };
  }
}

/**
 * The frame that brings `change`, its cards as `projected` writes them for one
 * device: the push of the changed cards alone after `cardPushFor` and the
 * rest. Undefined when that is not written as a push is, and the device is
 * then sent the whole list.
 */
export function cardsDeltaFrame(
  change: CardChange,
  projected: string,
  spelling: Spelling,
): string | undefined {
  const { seq } = change.upserts;
  const head = frameHead(seq, channelIn(CARDS, spelling));
  if (!projected.startsWith(head) || !projected.endsWith("]}")) return undefined;
  const cards = projected.slice(head.length, -1);
  return `${frameHead(seq, channelIn(CARDS_DELTA_CHANNEL, spelling))}{"baseSeq":${change.baseSeq},"ids":${change.ids},"upserts":${cards}}}`;
}
