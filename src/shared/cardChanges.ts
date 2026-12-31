import { z } from "zod";

/**
 * The card list as a connection sends it (docs/connection.md, "Changed
 * cards"): whole at first, then only the cards that changed. Each side of the
 * connection holds the list as of the last card push, so a held list with the
 * changes applied equals the whole list, order included.
 */

/** The contract change by which a view reads `CARDS_DELTA_CHANNEL` (`cards-delta.md`). */
export const CARDS_DELTA = "cards-delta";

/** The push that brings the changed cards in place of the whole `inf:cards`. */
export const CARDS_DELTA_CHANNEL = "inf:cards:delta";

export const cardsDeltaSchema = z.object({
  /** The number of the connection's card push before this one, whose list it changes. */
  baseSeq: z.number().int().positive(),
  /** Every open card's id, in the list's order. */
  ids: z.array(z.string().min(1)),
  /** The cards that are new or changed since `baseSeq`, whole. */
  upserts: z.array(z.looseObject({ id: z.string().min(1) })),
});
export type CardsDelta = z.infer<typeof cardsDeltaSchema>;

/**
 * The card list one connection's pushes add up to. Made anew for each
 * connection: the home counts its first card push from nothing too.
 */
export class HeldCards {
  private held: { seq: number; byId: Map<string, unknown> } | undefined;

  /** Holds a whole list (`inf:cards`) pushed under `seq`. */
  whole(seq: number, cards: unknown): void {
    this.held = undefined;
    if (!Array.isArray(cards)) return;
    const byId = new Map<string, unknown>();
    for (const card of cards) {
      const id = (card as { id?: unknown } | null)?.id;
      if (typeof id !== "string") return;
      byId.set(id, card);
    }
    this.held = { seq, byId };
  }

  /**
   * The whole list after a change pushed under `seq`, or null when it does
   * not follow from the list held: the connection lost its place.
   */
  changed(seq: number, change: unknown): unknown[] | null {
    const { held } = this;
    this.held = undefined;
    const read = cardsDeltaSchema.safeParse(change);
    if (!held || !read.success || read.data.baseSeq !== held.seq) return null;
    const upserts = new Map(read.data.upserts.map((card) => [card.id, card as unknown]));
    const byId = new Map<string, unknown>();
    for (const id of read.data.ids) {
      const card = upserts.get(id) ?? held.byId.get(id);
      if (card === undefined) return null;
      byId.set(id, card);
    }
    this.held = { seq, byId };
    return [...byId.values()];
  }
}
