import type { RiskAssessment } from "@shared/risk";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";
import { completionCardBody } from "../completionCard";

const CARD_ID = "past-merge-card";

type Input = { id: string; title: string; risk: RiskAssessment; words: string[] };

export const asked: HomeRead[] = [
  ["inf:cards:thread", [CARD_ID]],
  ["inf:cards:past", [CARD_ID]],
];

/** A long merge card the captain closed, with the risk its crewmate declared. */
export default function seed(userDataDir: string, { id, title, risk, words }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    cards.upsert({
      id,
      author: "crewmate",
      meta: "crewmate",
      priority: 30,
      title,
      body: completionCardBody(
        `<p>${words[0]}</p>`,
        `<p>${words[1]}</p>`,
        words.map((line) => `<p>${line}</p>`).join(""),
        words.map((line) => `<p>${line}</p>`).join(""),
      ),
      status: "ready",
      createdAt: Date.now() - 60_000,
      width: "wide",
      risk,
      actions: [
        { id: "discard", label: "Discard", danger: true },
        { id: "merge", label: "Merge", default: true },
      ],
    });
    cards.resolve(id, "close");
  } finally {
    db.close();
  }
}
