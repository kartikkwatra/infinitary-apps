import type { Card } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { CardDrafts } from "../../../src/core/orchestrator/cardDrafts";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

const CARD_ID = "card-asked-again";

/** What the test's story reads back: the card, and the answer brought over to it with its question's options. */
type Input = Pick<Card, "title" | "body" | "actions"> & {
  answer: FrameAnswer;
  options: readonly string[];
};

/** The card's thread, read when it shows. */
export const asked: HomeRead[] = [["inf:cards:thread", [CARD_ID]]];

/** The first mate's own card, started with an answer from a card that ended, as the core keeps it (`CarriedPicks.give`). */
export default function seed(
  userDataDir: string,
  { answer, options, title, body, actions }: Input,
): void {
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: CARD_ID,
      title,
      author: "firstmate",
      priority: 50,
      meta: "firstmate",
      body,
      status: "ready",
      createdAt: Date.now(),
      actions,
    });
    new CardDrafts(db, () => {}).giveBack(
      CARD_ID,
      undefined,
      { answers: [answer] },
      { from: "card-that-ended", picks: [{ answer, options }] },
    );
  } finally {
    db.close();
  }
}
