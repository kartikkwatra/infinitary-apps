import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { pngOf } from "../../../tests/helpers/pngs";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FileSide, mergeFile } from "./fileMerge";
import { lossIn } from "./githubChanges";
import { heldIn } from "./keptChanges";

/**
 * The two rules of the approved plan for a new version, on the code the share
 * command runs: "a change kept to oneself never appears in a version", and "no
 * change made on GitHub is lost without the card naming it". Every mix of what
 * each side did to two places of one file, side by side and apart, plus every
 * mix of whole files; what must be said is written beside each edit, never
 * worked out from the merge.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 300_000 });

const AT_ONCE = 8;
const scratch = join(scratchDir("infinitary-version-rules-"), "merges");

/** Judges every case and answers what each found wrong; cases with the same files run once. */
async function every<T, S extends Record<string, FileSide>, R>(
  cases: readonly T[],
  sidesOf: (one: T) => S,
  run: (sides: S) => Promise<R>,
  judge: (one: T, said: R) => string | undefined,
): Promise<string[]> {
  const runs = new Map<string, { sides: S; cases: T[] }>();
  for (const one of cases) {
    const sides = sidesOf(one);
    const key = JSON.stringify(sides, (_, value: unknown) => value ?? "no file");
    const known = runs.get(key) ?? { sides, cases: [] };
    known.cases.push(one);
    runs.set(key, known);
  }
  const wrong: string[] = [];
  const left = [...runs.values()];
  const worker = async () => {
    for (let next = left.pop(); next; next = left.pop()) {
      const said = await run(next.sides);
      for (const one of next.cases) {
        const why = judge(one, said);
        if (why) wrong.push(`${JSON.stringify(one)}: ${why}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return wrong.sort();
}

type Place = 0 | 1;
const both = <T>(one: (at: Place) => T) => [one(0), one(1)] as const;
const pairs = <T>(all: readonly T[]) => all.flatMap((a) => all.map((b) => [a, b] as const));

/** One file with two places, each holding these lines, side by side or with others between. */
const fileOf = (apart: boolean, lines: (at: Place) => readonly string[]) =>
  Buffer.from(
    `${["top of the file", ...lines(0), ...(apart ? ["between, one", "between, two"] : []), ...lines(1), "end of the file"].join("\n")}\n`,
  );

type Words = { was: string; next: string; mine: string };
/** Long lines tell where they came from; short ones only their place does. */
const LONG: readonly [Words, Words] = [
  { was: "first line", next: "first line, changed", mine: "a line of my own" },
  { was: "second line", next: "second line, changed", mine: "another of my own" },
];
const SHORT: readonly [Words, Words] = [
  { was: "a", next: "b", mine: "c" },
  { was: "d", next: "e", mine: "f" },
];

const EDITS = ["left", "changed", "removed", "inserted"] as const;
type Edit = (typeof EDITS)[number];
const edited = (edit: Edit, { was, next }: Words) =>
  ({ left: [was], changed: [next], removed: [], inserted: [was, next] })[edit];

/** What a draft did with one place. */
const DRAFTS = ["as before", "with the change", "my line instead", "gone", "both"] as const;
type Draft = (typeof DRAFTS)[number];
const drafted = (draft: Draft, edit: Edit, words: Words) =>
  ({
    "as before": [words.was],
    "with the change": edited(edit, words),
    "my line instead": [words.mine],
    gone: [],
    both: [...edited(edit, words), words.mine],
  })[draft];

it("names each file where a draft drops, takes back or replaces what GitHub gained", async () => {
  /** Whether the edit still stands in the draft; a removal stands as long as the old line stays away. */
  const stands = (edit: Edit, draft: Draft) =>
    edit === "left" ||
    draft === "with the change" ||
    draft === "both" ||
    (edit === "removed" && draft !== "as before");
  const cases = pairs(EDITS).flatMap((edits) =>
    pairs(DRAFTS).flatMap((drafts) => [true, false].map((apart) => ({ edits, drafts, apart }))),
  );
  let lost = 0;
  const wrong = await every(
    cases,
    ({ edits, drafts, apart }) => ({
      was: fileOf(apart, (at) => [LONG[at].was]),
      now: fileOf(apart, (at) => edited(edits[at], LONG[at])),
      draft: fileOf(apart, (at) => drafted(drafts[at], edits[at], LONG[at])),
    }),
    (sides) => lossIn(scratch, "panel.tsx", sides),
    ({ edits, drafts, apart }, loss) => {
      const kept = both((at) => stands(edits[at], drafts[at]));
      if (!kept[0] || !kept[1]) {
        lost++;
        return loss ? undefined : "lost, and not named";
      }
      // Away from every change of theirs, a change of mine needs no naming.
      const calm = both((at) => edits[at] === "left" || drafts[at] === "with the change");
      return apart && calm[0] && calm[1] && loss
        ? `named as ${loss}, and nothing is lost`
        : undefined;
    },
  );
  expect(wrong).toEqual([]);
  expect(cases).toHaveLength(4 * 4 * 5 * 5 * 2);
  expect(lost).toBeGreaterThan(300);
});

const WHOLE: Record<string, FileSide> = {
  "no file": undefined,
  "an empty file": Buffer.alloc(0),
  "one text": Buffer.from("one\n"),
  "another text": Buffer.from("two\n"),
  "one picture": pngOf(4, 4, { shade: 1 }),
  "another picture": pngOf(4, 4, { shade: 2 }),
};

it("names each whole file GitHub gained, changed or took away that a draft holds otherwise", async () => {
  const names = Object.keys(WHOLE);
  const cases = names.flatMap((was) =>
    names.flatMap((now) => names.map((draft) => ({ was, now, draft }))),
  );
  const wrong = await every(
    cases,
    ({ was, now, draft }) => ({ was: WHOLE[was], now: WHOLE[now], draft: WHOLE[draft] }),
    (sides) => lossIn(scratch, "notes", sides),
    ({ was, now, draft }, loss) => {
      // An empty file holds nothing a fuller one could lose.
      if (now === "an empty file" && draft !== "no file") return undefined;
      const lost = was !== now && now !== draft;
      return lost === (loss !== undefined) ? undefined : `said ${loss ?? "nothing"}`;
    },
  );
  expect(wrong).toEqual([]);
});

it("finds a kept change of a whole file wherever a draft holds the file as that change made it", async () => {
  const names = Object.keys(WHOLE);
  const cases = names.flatMap((from) =>
    names.flatMap((to) =>
      names.flatMap((shared) => names.map((draft) => ({ from, to, shared, draft }))),
    ),
  );
  let holding = 0;
  const wrong = await every(
    cases,
    ({ from, to, shared, draft }) => ({
      from: WHOLE[from],
      to: WHOLE[to],
      shared: WHOLE[shared],
      draft: WHOLE[draft],
    }),
    (sides) => heldIn(scratch, "notes", sides),
    ({ from, to, shared, draft }, held) => {
      if (from === to || draft === shared || draft === from)
        return held ? `said ${JSON.stringify(held)}, and it holds none` : undefined;
      // An emptied file tells of the kept change only where the shared copy still has what was there.
      if (draft !== to || (to === "an empty file" && shared !== from)) return undefined;
      holding++;
      if (!held) return "holds a kept file, and nothing said so";
      const quoted = [...held.lines, ...held.back];
      return quoted.every((line) => line === "one" || line === "two")
        ? undefined
        : `quotes ${JSON.stringify(quoted)}`;
    },
  );
  expect(wrong).toEqual([]);
  expect(holding).toBeGreaterThan(100);
});

it.each([
  ["long", LONG],
  ["short", SHORT],
] as const)(
  "finds a kept change of %s lines wherever a draft holds any of it, and nowhere else",
  async (_, words) => {
    const cases = pairs(EDITS).flatMap((edits) =>
      // Whether the shared copy has the kept change at each place by now, as when they let it out once.
      pairs([false, true]).flatMap((known) =>
        pairs(DRAFTS).flatMap((drafts) =>
          [true, false].map((apart) => ({ edits, known, drafts, apart })),
        ),
      ),
    );
    let holding = 0;
    const wrong = await every(
      cases,
      ({ edits, known, drafts, apart }) => ({
        from: fileOf(apart, (at) => [words[at].was]),
        to: fileOf(apart, (at) => edited(edits[at], words[at])),
        shared: fileOf(apart, (at) => (known[at] ? edited(edits[at], words[at]) : [words[at].was])),
        draft: fileOf(apart, (at) => drafted(drafts[at], edits[at], words[at])),
      }),
      (sides) => heldIn(scratch, "panel.tsx", sides),
      ({ edits, known, drafts, apart }, held) => {
        const secret = both((at) => edits[at] !== "left" && !known[at]);
        const out = both(
          (at) => secret[at] && (drafts[at] === "with the change" || drafts[at] === "both"),
        );
        if (out[0] || out[1]) {
          holding++;
          return held ? undefined : "holds a kept change, and nothing said so";
        }
        const free = both((at) => !secret[at] || drafts[at] === "as before");
        return apart && free[0] && free[1] && held
          ? `said ${JSON.stringify(held)}, and it holds none`
          : undefined;
      },
    );
    expect(wrong).toEqual([]);
    expect(holding).toBeGreaterThan(300);
  },
);

type FactWords = { key: string; was: unknown; next: unknown; mine: unknown };
/** A manifest's two facts, one of them a list. */
const FACTS: readonly [FactWords, FactWords] = [
  { key: "description", was: "The time.", next: "The time in Tokyo.", mine: "A clock." },
  { key: "tags", was: ["clock", "time"], next: ["clock", "travel"], mine: ["clock", "desk"] },
];
const FACT_EDITS = ["left", "changed", "removed"] as const;
const FACT_DRAFTS = ["as before", "with the change", "my own instead", "gone"] as const;

it("finds a kept change of a manifest's facts in a draft, whatever its layout and version", async () => {
  const manifest = (version: string, fact: (at: Place) => unknown, indent?: number) =>
    Buffer.from(
      JSON.stringify(
        { id: "clock", version, [FACTS[0].key]: fact(0), [FACTS[1].key]: fact(1) },
        null,
        indent,
      ),
    );
  const changed = (edit: (typeof FACT_EDITS)[number], { was, next }: FactWords) =>
    ({ left: was, changed: next, removed: undefined })[edit];
  const cases = pairs(FACT_EDITS).flatMap((edits) =>
    pairs([false, true]).flatMap((known) =>
      pairs(FACT_DRAFTS).map((drafts) => ({ edits, known, drafts })),
    ),
  );
  let holding = 0;
  const wrong = await every(
    cases,
    ({ edits, known, drafts }) => ({
      from: manifest("1.0.0", (at) => FACTS[at].was, 2),
      to: manifest("1.0.0", (at) => changed(edits[at], FACTS[at]), 2),
      shared: manifest(
        "1.0.0",
        (at) => (known[at] ? changed(edits[at], FACTS[at]) : FACTS[at].was),
        2,
      ),
      draft: manifest(
        "1.1.0",
        (at) =>
          ({
            "as before": FACTS[at].was,
            "with the change": changed(edits[at], FACTS[at]),
            "my own instead": FACTS[at].mine,
            gone: undefined,
          })[drafts[at]],
      ),
    }),
    (sides) => heldIn(scratch, "manifest.json", sides),
    ({ edits, known, drafts }, held) => {
      const secret = both((at) => edits[at] !== "left" && !known[at]);
      const out = both(
        (at) =>
          secret[at] &&
          (drafts[at] === "with the change" || (edits[at] === "removed" && drafts[at] === "gone")),
      );
      if (out[0] || out[1]) {
        holding++;
        return held ? undefined : "holds a kept fact, and nothing said so";
      }
      const free = both((at) => !secret[at] || drafts[at] === "as before");
      return free[0] && free[1] && held
        ? `said ${JSON.stringify(held)}, and it holds none`
        : undefined;
    },
  );
  expect(wrong).toEqual([]);
  expect(holding).toBeGreaterThan(100);
});

it("starts a version with my newer change and none of the kept one, or leaves it to be settled", async () => {
  const cases = pairs(EDITS).flatMap((kept) =>
    // Whether I added a line of my own at each place after keeping the first change.
    pairs([false, true]).flatMap((mine) =>
      pairs(EDITS).flatMap((theirs) =>
        [true, false].map((apart) => ({ kept, mine, theirs, apart })),
      ),
    ),
  );
  const their = both((at) => ({ ...LONG[at], next: `changed on GitHub, ${at}` }));
  let clean = 0;
  const wrong = await every(
    cases,
    ({ kept, mine, theirs, apart }) => {
      const base = (at: Place) => edited(kept[at], LONG[at]);
      return {
        base: fileOf(apart, base),
        ours: fileOf(apart, (at) => edited(theirs[at], their[at])),
        theirs: fileOf(apart, (at) => (mine[at] ? [...base(at), LONG[at].mine] : base(at))),
      };
    },
    (sides) => mergeFile(scratch, "panel.tsx", sides),
    ({ kept, mine, theirs }, merged) => {
      if (merged === "clash") return undefined;
      clean++;
      const lines = new Set(merged.bytes?.toString("utf8").split("\n"));
      for (const at of [0, 1] as const) {
        if (kept[at] !== "left" && lines.has(LONG[at].next)) return "holds the kept line";
        if (kept[at] === "removed" && theirs[at] === "left" && !lines.has(LONG[at].was))
          return "took a line away as the kept change did";
        if (lines.has(LONG[at].mine) !== mine[at]) return "lost my own line, or made one up";
        if ((theirs[at] === "changed" || theirs[at] === "inserted") && !lines.has(their[at].next))
          return "lost GitHub's line";
        if (theirs[at] === "removed" && lines.has(LONG[at].was)) return "undid GitHub's removal";
      }
      return undefined;
    },
  );
  expect(wrong).toEqual([]);
  expect(clean).toBeGreaterThan(100);
});
