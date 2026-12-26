import { PLACE_SAID } from "@shared/deviceNames";
import { inLanguage } from "@shared/i18n/current";
import { type Said, wordSaid } from "@shared/i18n/said";
import type { WorkHours } from "@shared/workHours";
import { describe, expect, it } from "vitest";
import { hoursMoveLine } from "./hoursEnd";
import { hoursHost, hoursTask, MACBOOK, MINI } from "./hoursEndTestKit";

/**
 * INF-17148: the Czech lines for a task moved, paused or resumed by hours
 * read correctly when the computer is the one being used. The catalog gives
 * Czech one form of this computer, "tento počítač", so a line may name it
 * only where that form is right, never after "z počítače" or "na počítači".
 */
const DIRECTION = "Run ledger work on this computer only between 2 and 8 AM.";
const inCzech = (facts: readonly Said[]) =>
  inLanguage("cs", () => facts.map((fact) => wordSaid(fact)));

// Wednesday Dec 16 2026, 9:00 AM in Los Angeles.
const START = Date.UTC(2026, 11, 16, 17, 0);
const QUARTER = 15 * 60_000;
/** Open from 9:15 AM, one look after the sweep's first. */
const FROM_NEXT_LOOK: WorkHours = {
  zone: "America/Los_Angeles",
  windows: [{ days: [0, 1, 2, 3, 4, 5, 6], from: 9 * 60 + 15, to: 17 * 60 }],
};

/** What Activity says as a task here pauses with nowhere to go, then goes on a quarter hour later. */
async function pausedThenResumed(by: { because: string } | { hours: WorkHours }): Promise<Said[]> {
  let now = START;
  const { sweep, seen } = hoursHost({
    tasks: [hoursTask("t-ledger", "Fix the ledger export's rounding", MACBOOK.computerId)],
    directions: "because" in by ? [DIRECTION] : [],
    answer: (_facts, questions) =>
      Object.fromEntries(
        Object.keys(questions).map((key) => {
          if (key.startsWith("stay_")) return [key, now === START ? "notnow" : "none"];
          if (key.startsWith("dir_")) return [key, "notnow"];
          if (key.startsWith("because_") && "because" in by) return [key, by.because];
          return [key, "none"];
        }),
      ),
    facts: () => ({ automatic: true, kept: false, movable: true, safePause: true }),
    now: () => now,
    takes: async () => false,
    hoursOf: (computerId) =>
      "hours" in by && computerId === MACBOOK.computerId ? by.hours : undefined,
  });
  await sweep.sweep();
  now += QUARTER;
  await sweep.sweep();
  return seen.flatMap((event) =>
    (event.kind === "pause" || event.kind === "resume") && event.said ? [event.said] : [],
  );
}

describe("the hours lines in Czech, on the computer they speak of", () => {
  it("says a move off this computer, and one onto it", () => {
    const whys = [{ direction: DIRECTION }, {}, { workHours: true as const }];
    const off = (when: "asked" | "moved") =>
      whys.map((why) => hoursMoveLine(why, PLACE_SAID.this, MINI.name, when).said);
    expect(inCzech([...off("asked"), ...off("moved")])).toEqual([
      "Na konci svého kola opustí tento počítač a přesune se na Kun's Mac mini, jak říká vaše trvalá zásada: „Run ledger work on this computer only between 2 and 8 AM“.",
      "Na konci svého kola opustí tento počítač a přesune se na Kun's Mac mini: vaše trvalé zásady teď už tento počítač nepovolují.",
      "Na konci svého kola opustí tento počítač a přesune se na Kun's Mac mini: doba, kdy tento počítač přijímá práci, kterou mu aplikace posílá, skončila.",
      "Opustil tento počítač a přesunul se na Kun's Mac mini, jak říká vaše trvalá zásada: „Run ledger work on this computer only between 2 and 8 AM“.",
      "Opustil tento počítač a přesunul se na Kun's Mac mini: vaše trvalé zásady teď už tento počítač nepovolují.",
      "Opustil tento počítač a přesunul se na Kun's Mac mini: doba, kdy tento počítač přijímá práci, kterou mu aplikace posílá, skončila.",
    ]);
    expect(inCzech([hoursMoveLine({}, MINI.name, PLACE_SAID.this, "moved").said])).toEqual([
      "Opustil Kun's Mac mini a přesunul se na tento počítač: vaše trvalé zásady teď už Kun's Mac mini nepovolují.",
    ]);
  });

  it("says a pause here, then that the task goes on here", async () => {
    expect(inCzech(await pausedThenResumed({ because: "directiona" }))).toEqual([
      "Pozastaven – drží ho tento počítač, dokud vaše trvalá zásada nedovolí, aby ho převzal některý počítač: „Run ledger work on this computer only between 2 and 8 AM“. Zprávy pro něj čekají.",
      "V úkolu pokračuje tento počítač: vaše trvalé zásady mu to znovu povolují.",
    ]);
    expect(inCzech(await pausedThenResumed({ because: "none" }))).toEqual([
      "Pozastaven – drží ho tento počítač, dokud vaše trvalé zásady nedovolí, aby ho převzal některý počítač. Zprávy pro něj čekají.",
      "V úkolu pokračuje tento počítač: vaše trvalé zásady mu to znovu povolují.",
    ]);
    expect(inCzech(await pausedThenResumed({ hours: FROM_NEXT_LOOK }))).toEqual([
      "Pozastaven – drží ho tento počítač, dokud některému počítači nezačne doba, kdy přijímá práci, kterou mu aplikace posílá. Zprávy pro něj čekají.",
      "V úkolu pokračuje tento počítač: znovu začala doba, kdy přijímá práci, kterou mu aplikace posílá.",
    ]);
  });
});
