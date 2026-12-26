import type { DecisionAnswer, DecisionState } from "@shared/decisions";
import { describe, expect, it, onTestFinished } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { DecisionStore } from "../storage/decisionStore";
import { type MergeDirection, type RadarReading, READING_QUESTION_VERSION } from "./mergeQuestion";
import { MergeReadings, READING_VOTES, wordsSha } from "./mergeReadings";

// The captain chose "Read each direction once, when its words are added or
// change, and keep the reading" (INF-14691).

const lowMerges: MergeDirection = {
  id: "d-meter-low",
  text: "In meter, a change rated low on every risk dimension merges on its own once all checks pass.",
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "everywhere",
};

type Vote = RadarReading | "failed" | "abstained";

function models(answers: Vote[]) {
  const asked: string[] = [];
  const switches = { mark: 0 };
  let next = 0;
  return {
    asked,
    switches,
    models: {
      allowsUse: () => true,
      switchMark: () => switches.mark,
      decide: async (
        _caller: unknown,
        state: DecisionState,
      ): Promise<Record<string, DecisionAnswer>> => {
        asked.push(String(state.facts.direction));
        const answer = answers[next++ % answers.length] ?? "failed";
        if (answer === "failed" || answer === "abstained")
          return {
            reading: { value: "unsure", outcome: answer, version: READING_QUESTION_VERSION },
          };
        return {
          reading: { value: answer, outcome: "answered", version: READING_QUESTION_VERSION },
        };
      },
    },
  };
}

// A unit worker is held to its memory limit only between files, so a database
// left open by each case here would add up with nothing to stop it.
function openLedger(): DecisionStore {
  const db = freshDatabase();
  onTestFinished(() => {
    db.close();
  });
  return new DecisionStore(db);
}

function readings(answers: Vote[], ledger = openLedger()) {
  const { models: m, asked, switches } = models(answers);
  const unreadable: string[] = [];
  const owner = new MergeReadings(
    m,
    ledger,
    () => 1000,
    (d) => unreadable.push(d.id),
  );
  return { owner, asked, ledger, unreadable, switches };
}

const signal = new AbortController().signal;

describe("MergeReadings", () => {
  it("keeps a direction's reading and reads the same words without asking again", async () => {
    const { owner, asked, ledger } = readings(["merge-all-low"]);

    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "merge-all-low" });
    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "merge-all-low" });

    expect(asked).toHaveLength(READING_VOTES);
    expect(
      ledger.mergeReading("d-meter-low", wordsSha(lowMerges), READING_QUESTION_VERSION),
    ).toMatchObject({ reading: "merge-all-low" });
  });

  it("asks again once the direction's words change", async () => {
    const { owner, asked } = readings(["merge-all-low"]);
    await owner.read([lowMerges], signal);

    const reworded = {
      ...lowMerges,
      text: "In meter, ask me before merging any change rated high on any risk dimension.",
      revision: 2,
    };
    await owner.read([reworded], signal);

    expect(asked).toHaveLength(2 * READING_VOTES);
    expect(asked.at(-1)).toContain("rated high on any risk dimension");
  });

  it("keeps the reading most votes gave", async () => {
    const { owner } = readings(["merge-all-low", "unsure", "merge-all-low"]);

    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "merge-all-low" });
  });

  it("keeps unsure when no reading has a majority", async () => {
    const { owner } = readings(["merge-all-low", "merge-no-high", "none"]);

    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "unsure" });
  });

  it("keeps nothing when a vote failed and the others differ, so the next read asks again", async () => {
    const { owner, asked } = readings(["merge-all-low", "failed", "merge-no-high"]);

    expect(await owner.read([lowMerges], signal)).toEqual({});
    expect(owner.kept([lowMerges])).toEqual({});
    await owner.read([lowMerges], signal);
    expect(asked).toHaveLength(2 * READING_VOTES);
  });

  it("keeps nothing when too few votes answered, so the next read asks again", async () => {
    const { owner, asked } = readings(["merge-all-low", "failed", "failed"]);

    expect(await owner.read([lowMerges], signal)).toEqual({});
    expect(owner.kept([lowMerges])).toEqual({});
    await owner.read([lowMerges], signal);
    expect(asked).toHaveLength(2 * READING_VOTES);
  });

  // INF-15759: Jev's below-floor abstentions were kept as unsure for every
  // merge direction, which stopped every merge under them. With no fallback
  // to the person's own model ("drop. don't fallback"), the captain chose on
  // INF-15890's review that such words read as unsure for that read only.
  it("reads words most votes abstained on as unsure for that read only, asks again, and tells the person once", async () => {
    const { owner, asked, unreadable } = readings(["abstained"]);

    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "unsure" });
    expect(owner.kept([lowMerges])).toEqual({});
    await owner.read([lowMerges], signal);
    expect(asked).toHaveLength(2 * READING_VOTES);
    expect(unreadable).toEqual(["d-meter-low"]);
  });

  // INF-15890's review: the told mark lived in memory, so every start told
  // the person again about each direction its read ahead could not read.
  it("tells the person once per words across a restart", async () => {
    const first = readings(["abstained"]);
    await first.owner.read([lowMerges], signal);
    const restarted = readings(["abstained"], first.ledger);
    await restarted.owner.read([lowMerges], signal);

    expect(first.unreadable).toEqual(["d-meter-low"]);
    expect(restarted.unreadable).toEqual([]);
  });

  // INF-15890's review: a read ahead at every start and knowledge write asked
  // each abstained direction three more billed calls.
  it("reads ahead nothing for words most votes just abstained on until a switch moves, while an offer still asks", async () => {
    const { owner, asked, switches } = readings(["abstained"]);
    await owner.read([lowMerges], signal, "export-format");

    await owner.readAhead(lowMerges, signal);
    expect(asked).toHaveLength(READING_VOTES);
    await owner.read([lowMerges], signal, "export-format");
    expect(asked).toHaveLength(2 * READING_VOTES);
    switches.mark = 1;
    await owner.readAhead(lowMerges, signal);
    expect(asked).toHaveLength(3 * READING_VOTES);
  });

  it("keeps nothing when one vote abstained and the two answers differ", async () => {
    const { owner } = readings(["merge-all-low", "abstained", "none"]);

    expect(await owner.read([lowMerges], signal)).toEqual({});
  });

  it("keeps an answered unsure and tells the person once, by direction", async () => {
    const { owner, unreadable } = readings(["unsure"]);

    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "unsure" });
    expect(await owner.read([lowMerges], signal)).toEqual({ "d-meter-low": "unsure" });
    expect(unreadable).toEqual(["d-meter-low"]);
  });

  it("shares one ask between a read ahead and a merge offer reading the same words", async () => {
    const { owner, asked } = readings(["merge-all-low"]);

    const [ahead, offer] = await Promise.all([
      owner.read([lowMerges], signal),
      owner.read([lowMerges], signal, "export-format"),
    ]);

    expect(ahead).toEqual(offer);
    expect(asked).toHaveLength(READING_VOTES);
  });
});

// Formal verification, bounded: every combination of three votes over the
// outcomes a reading can get. The rule, from INF-15759's spec: a reading is
// kept only from answered votes, as the reading two or more answers name, or
// as unsure when all three answered with no two alike; anything else keeps
// nothing. Words two or more votes abstained on read as unsure for that read
// only, kept nowhere. The person is told once when the read is unsure for
// either reason.
describe("the kept reading over every three votes", () => {
  const outcomes: Vote[] = ["none", "merge-all-low", "unsure", "abstained", "failed"];
  const combinations = outcomes.flatMap((a) =>
    outcomes.flatMap((b) => outcomes.map((c) => [a, b, c] as Vote[])),
  );

  function ruleSays(votes: Vote[]): RadarReading | undefined {
    const answered = votes.filter((v) => v !== "abstained" && v !== "failed") as RadarReading[];
    for (const reading of answered)
      if (answered.filter((other) => other === reading).length >= 2) return reading;
    return answered.length === 3 ? "unsure" : undefined;
  }

  function readSays(votes: Vote[]): RadarReading | undefined {
    const kept = ruleSays(votes);
    if (kept) return kept;
    return votes.filter((v) => v === "abstained").length >= 2 ? "unsure" : undefined;
  }

  it.each(combinations.map((votes) => [votes.join(","), votes] as const))(
    "%s",
    async (_name, votes) => {
      const { owner, unreadable } = readings(votes);
      const kept = ruleSays(votes);
      const read = readSays(votes);
      expect(await owner.read([lowMerges], signal)).toEqual(read ? { "d-meter-low": read } : {});
      expect(owner.kept([lowMerges])).toEqual(kept ? { "d-meter-low": kept } : {});
      expect(unreadable).toEqual(read === "unsure" ? ["d-meter-low"] : []);
    },
  );
});
