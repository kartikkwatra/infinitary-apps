import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

const CARD_ID = "card-footer-long-default";

/** The card's thread, which the window reads when the card shows. */
export const asked: HomeRead[] = [["inf:cards:thread", [CARD_ID]]];

/** One first mate decision whose recommended choice reads `label`. */
export default function seed(
  userDataDir: string,
  { title, label }: { title: string; label: string },
): void {
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: CARD_ID,
      title,
      author: "firstmate",
      priority: 50,
      meta: "firstmate",
      body: "<p>Three customers still sign in through the older page.</p>",
      status: "ready",
      createdAt: Date.now(),
      actions: [
        { id: "remove", label: "Remove it now", variant: "secondary" },
        { id: "keep", label, variant: "primary", default: true },
      ],
    });
  } finally {
    db.close();
  }
}
