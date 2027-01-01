import { describe, expect, it } from "vitest";
import {
  atVersions,
  type ChangePresentationDraft,
  changePresentationDraftSchema,
} from "./changePresentation";
import { RISK_DIMENSIONS } from "./risk";

// Intent: INF-21966's approved plan, "One change story for every change, in one command". Its
// rules: each part a card shows is required, "a reason for every risk rating included", "the app
// fills base, head and picture versions", and what the author did write stands as written.

const BASE = "0b3d86887b0494f86a0a07cbe22990db142807a1";
const HEAD = "5ca2d466ee21f9733827383f23df81f3874e0d10";
const EARLIER = "87b1c9d02a4a4c2f8f7f3f1f0f2be0f5a0f4f1a9";
const RATED = Object.fromEntries(
  RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "One cart file." }]),
);
const STORY = {
  title: "fix(cart): keep the total when a line is removed",
  why: ["Removing a line left the old total on screen."],
  whatChanged: ["The total follows each removed line."],
  before: ["Removing a 12 euro line left 40 euros."],
  after: ["Removing a 12 euro line shows 28 euros."],
  noPicture: "The total is a number the cart tests read.",
  checked: [{ check: "Cart tests", result: "14 passed." }],
  verification: ["npm test: 14 passed."],
  risk: RATED,
  unfinished: [],
};
const read = (story: unknown) => changePresentationDraftSchema.safeParse(story);

describe("the change story's one form", () => {
  it("takes the story exactly when every part a card shows is there, over every set of parts", () => {
    const parts = Object.keys(STORY);
    for (let kept = 0; kept < 2 ** parts.length; kept++) {
      const names = parts.filter((_, at) => kept & (1 << at));
      const story = Object.fromEntries(
        names.map((name) => [name, STORY[name as keyof typeof STORY]]),
      );
      if (read(story).success !== (names.length === parts.length))
        expect.fail(`wrong answer with only ${names.join(", ")}`);
    }
    expect(parts).toHaveLength(10);
  });

  it("takes the risk exactly when each dimension has a level and a reason, in every combination", () => {
    const choices = [
      undefined,
      { level: "high" },
      { level: "low", why: "One cart file." },
      { level: "high", why: "A wrong total is charged." },
    ] as const;
    let tried = 0;
    for (let code = 0; code < choices.length ** RISK_DIMENSIONS.length; code++) {
      const picks = RISK_DIMENSIONS.map(
        (dimension, at) =>
          [dimension, choices[Math.floor(code / choices.length ** at) % choices.length]] as const,
      );
      const risk = Object.fromEntries(picks.filter(([, pick]) => pick));
      const parsed = read({ ...STORY, risk });
      tried++;
      if (parsed.success !== picks.every(([, pick]) => pick && "why" in pick))
        expect.fail(`wrong answer for ${JSON.stringify(risk)}`);
      if (parsed.success) expect(parsed.data.risk).toEqual(risk);
    }
    expect(tried).toBe(16_384);
  });

  it("fills each version left out, keeps each one given and moves no word, in every combination", () => {
    const given = [undefined, EARLIER] as const;
    const media = (captureHead: string | undefined) => ({
      path: "cart.png",
      alt: "The cart",
      inspected: true as const,
      ...(captureHead ? { captureHead, applicability: "The cart was the same then." } : {}),
    });
    const { noPicture: _none, ...seen } = STORY;
    for (const base of given)
      for (const head of given)
        for (const taken of given)
          for (const shown of given) {
            const story = {
              ...seen,
              ...(base ? { base } : {}),
              ...(head ? { head } : {}),
              views: [
                {
                  id: "cart",
                  caption: "The cart",
                  kind: "changed",
                  before: [media(taken)],
                  after: [{ ...media(shown), faults: [] }],
                },
              ],
            };
            const filled = atVersions(
              changePresentationDraftSchema.parse(story) as ChangePresentationDraft,
              { base: BASE, head: HEAD },
            );
            const [view] = story.views;
            expect(filled).toEqual({
              ...story,
              base: base ?? BASE,
              head: head ?? HEAD,
              requiredActions: [],
              views: [
                {
                  ...view,
                  before: [{ ...media(taken), captureHead: taken ?? base ?? BASE }],
                  after: [{ ...media(shown), faults: [], captureHead: shown ?? head ?? HEAD }],
                },
              ],
            });
          }
  });

  it("reads sending the story as its author's word that it may be shared, and refuses a no", () => {
    expect(read(STORY).success).toBe(true);
    expect(read({ ...STORY, publishable: false }).success).toBe(false);
  });
});
