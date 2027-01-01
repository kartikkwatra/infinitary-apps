import type { CardAction } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { CardDrafts } from "../../../src/core/orchestrator/cardDrafts";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

type Seeded = { id: string; title: string; body: string; actions: CardAction[] };

/** The stack in the order shown, and the picks another window left on one of its cards. */
type Input = { cards: Seeded[]; drafted: string; answers: FrameAnswer[] };

/** Each card's thread, read as the card shows. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", ["reading"]],
  ["inf:cards:thread", ["harbour"]],
];

/** The first mate's own cards, filed a moment apart in the order given, one with another window's draft. */
export default function seed(userDataDir: string, { cards, drafted, answers }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const store = new CardStore(db);
    for (const [at, { id, title, body, actions }] of cards.entries())
      store.upsert({
        id,
        author: "firstmate",
        meta: "firstmate",
        priority: 25,
        title,
        body,
        actions,
        status: "ready",
        createdAt: 1000 + at,
      });
    new CardDrafts(db, () => {}).change(drafted, { since: 0, answers });
  } finally {
    db.close();
  }
}
