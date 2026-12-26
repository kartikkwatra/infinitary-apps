import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

const CARD_IDS = ["list-plan", "list-window", "list-export"] as const;

type Input = { titles: [string, string, string] };

/** Each card's thread, read when it shows or is prepared. */
export const asked: HomeRead[] = CARD_IDS.map((id) => ["inf:cards:thread", [id]]);

/**
 * Three of the first mate's decisions, so the list beside a maximized card has
 * rows to pick between.
 */
export default function seed(userDataDir: string, { titles }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    for (const [n, id] of CARD_IDS.entries())
      cards.upsert({
        id,
        author: "firstmate",
        meta: "firstmate",
        priority: 30 - n,
        title: titles[n] as string,
        body: "<p>I recommend the second plan: it keeps billing and login in one release.</p>",
        status: "ready",
        createdAt: Date.now() + n,
        actions: [
          { id: "later", label: "Save for later", variant: "secondary" },
          { id: "go", label: "Approve", variant: "primary", default: true },
        ],
      });
  } finally {
    db.close();
  }
}
