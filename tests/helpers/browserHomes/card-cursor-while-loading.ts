import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

const CARDS = [
  { id: "card-cursor-loading-first", priority: 30 },
  { id: "card-cursor-loading-next", priority: 20 },
];
export const asked: HomeRead[] = CARDS.map(({ id }) => ["inf:cards:thread", [id]]);

/** The card `card-cursor.spec.ts` opens on, and one more behind it, titled `titles` in order. */
export default function seed(userDataDir: string, titles: readonly string[]): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    for (const [at, card] of CARDS.entries()) {
      cards.upsert({
        ...card,
        author: "firstmate",
        meta: "firstmate",
        title: titles[at] ?? "",
        body: "<p>The nightly export now writes one file per project.</p>",
        actions: [{ id: "approve", label: "Approve", variant: "primary", default: true }],
        status: "ready",
        createdAt: Date.now(),
      });
    }
  } finally {
    db.close();
  }
}
