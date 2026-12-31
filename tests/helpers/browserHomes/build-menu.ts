import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

const CARD_ID = "build-menu";

/** The card's thread, which the window reads when the card shows. */
export const asked: HomeRead[] = [["inf:cards:thread", [CARD_ID]]];

/** One ready plan of parts, its approval marked as the host marks one that files builds. */
export default function seed(userDataDir: string, { title }: { title: string }): void {
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: CARD_ID,
      title,
      author: "crewmate",
      priority: 50,
      meta: "meterlab",
      body: "<p>The meter shows a dash until its first poll. The plan reads it once on the first paint.</p>",
      status: "ready",
      createdAt: Date.now(),
      actions: [
        { id: "abandon", label: "Abandon", variant: "secondary", declines: true },
        { id: "defer", label: "Save and defer", variant: "secondary" },
        { id: "critique", label: "Critique", variant: "secondary", critique: true },
        {
          id: "approve",
          label: "Approve and build",
          variant: "primary",
          default: true,
          builds: true,
          follows: "Two builds start now; the old meter stays until the first merges.",
        },
      ],
    });
  } finally {
    db.close();
  }
}
