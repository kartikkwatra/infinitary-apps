import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

type Note = { id: string; title: string; body: string; line?: string };

type Input = { notes: Note[] };

/** The first card's thread, which the first screen's language sweep reads. */
export const asked: HomeRead[] = [["inf:cards:thread", ["first"]]];

/** Cards on the stack that take replies, filed a moment apart in the order given; `line` begins a thread. */
export default function seed(userDataDir: string, { notes }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const store = new CardStore(db);
    for (const [at, { id, title, body, line }] of notes.entries()) {
      store.upsert({
        id,
        author: "firstmate",
        meta: "firstmate",
        priority: 25,
        title,
        body,
        actions: [
          { id: "later", label: "Save for later", variant: "secondary" },
          { id: "go", label: "Approve", variant: "primary", default: true },
        ],
        status: "ready",
        createdAt: 1000 + at,
      });
      if (line) store.appendMessage({ cardId: id, who: "captain", text: line, at: 2000 + at });
    }
  } finally {
    db.close();
  }
}
