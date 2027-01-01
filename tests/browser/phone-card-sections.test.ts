import type { CardSection } from "@shared/cardSectionName";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";
import { drawnNow, OUTSIDE, SECTION_BODY, SECTIONS, section } from "./sectionCard";

/**
 * Formal verification, bounded check, the phone page's half (part
 * section-moves-phones of INF-16689's approved plan; the call's half is
 * `src/core/call/voiceShowSection.bounded.test.ts`, and the kits' tests hold
 * the card and version check). The rule, from the plan: a show-section move
 * brings into view only the section the voice named, on the version of the
 * card it was told, or moves nothing and says why.
 *
 * On the phone's own card page (`cardHost.ts`), as its web view holds it:
 * every section of a card holding each kind, asked for with no words, words it
 * holds and words only the card's opening holds, on a page that lights words
 * and one that cannot, under a scroller that shows the whole section and one
 * that shows little more than a line. The phone's scroller goes where the page
 * answers, so the answer is what is checked, against where the frame drew the
 * section.
 */

/** Taller than the card, so a section and its words are always in sight together. */
const TALL = 20_000;
/** A line of the card and a little more, so words below the section's name need the scroller to go further. */
const SHORT = 60;

const inBody = <T>(read: (argument: string) => T, argument = ""): Promise<T> =>
  commands.evaluateInFrame({ title: "Card body" }, read.toString(), argument) as Promise<T>;
const pageNow = () => inBody(drawnNow);
const place = (id: string) =>
  inBody((target) => {
    const box = document.getElementById(target)?.getBoundingClientRect();
    return box ? { top: box.top, bottom: box.bottom } : null;
  }, id);
/** Where the lit words stand, whole. */
const litPlace = () =>
  inBody(() => {
    const lit = [...(CSS.highlights.get("inf-find-current") ?? [])][0];
    if (!lit) return null;
    const range = document.createRange();
    range.setStart(lit.startContainer, lit.startOffset);
    range.setEnd(lit.endContainer, lit.endOffset);
    const box = range.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom };
  });

async function atRest(): Promise<void> {
  window.phoneCard.unlight();
  await inBody(() => {
    for (const fold of document.querySelectorAll("details")) fold.open = false;
  });
  await expect.poll(pageNow).toEqual({ open: [], lit: null });
}

async function mounted(): Promise<void> {
  window.webkit = { messageHandlers: { cardHost: { postMessage: async () => null } } };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  await window.phoneCard.mount({
    body: SECTION_BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "regular",
  });
  await vi.waitFor(async () => expect(await place("changes")).not.toBeNull(), 5_000);
}

/** Every section by every kind of words; `lights` is whether this page draws lit words. */
async function sweep(lights: boolean): Promise<number> {
  let ran = 0;
  for (const { id, section: named, opens, holds } of SECTIONS)
    for (const words of new Set([undefined, holds, OUTSIDE]))
      for (const sight of [TALL, SHORT]) {
        ran += 1;
        const where = `${id}, words ${words}, sight ${sight}, lights ${lights}`;
        await atRest();
        const shown = await window.phoneCard.section({
          section: named,
          sight,
          ...(words ? { words } : {}),
        });
        if (typeof shown === "string") throw new Error(`${where}: ${shown}`);
        const became = words === holds ? (lights ? "lit" : "unlit") : "missing";
        expect(shown.words, where).toBe(words ? became : undefined);
        const now = await pageNow();
        expect(now.open.toSorted(), where).toEqual(opens.toSorted());
        const stands = await place(id);
        if (!stands) throw new Error(`${where}: not drawn`);
        const lit = await litPlace();
        if (words && became === "lit") {
          expect(now.lit?.words.toLowerCase(), where).toBe(words.toLowerCase());
          // A heading holds none of the words under it, so only its own fold is an element around them.
          expect(now.lit?.inside, where).toEqual(
            expect.arrayContaining(named.kind === "heading" ? opens : [id]),
          );
          if (!lit) throw new Error(`${where}: nothing lit`);
          // The words are whole in sight, and the scroller goes past the section's top only as far as they need.
          expect(shown.top, where).toBeGreaterThanOrEqual(stands.top - 1);
          expect(shown.top, where).toBeLessThanOrEqual(lit.top + 1);
          expect(shown.top + sight, where).toBeGreaterThanOrEqual(lit.bottom - 1);
          if (lit.bottom <= stands.top + sight) expect(shown.top, where).toBeCloseTo(stands.top, 0);
        } else {
          expect(now.lit, where).toBeNull();
          expect(shown.top, where).toBeCloseTo(stands.top, 0);
        }
        // The phone waits for its view to stand as tall as this before it scrolls, so it holds the section.
        expect(shown.height, where).toBeGreaterThanOrEqual(shown.top);
        expect(shown.height, where).toBe(document.querySelector("iframe")?.clientHeight);
      }
  return ran;
}

async function movesNothingForASectionNotDrawn(): Promise<void> {
  await atRest();
  const wrong: CardSection[] = [
    section("heading", "Retired"),
    section("heading", "No such section"),
    ...SECTIONS.flatMap(({ section: named }) => [
      { ...named, nth: named.of + 1, of: named.of + 1 },
      { ...named, kind: named.kind === "fold" ? ("figure" as const) : ("fold" as const) },
    ]),
  ];
  for (const named of wrong) {
    expect(
      await window.phoneCard.section({ section: named, words: "one row per marker", sight: TALL }),
      JSON.stringify(named),
    ).toBe("missing");
    expect(await pageNow(), JSON.stringify(named)).toEqual({ open: [], lit: null });
  }
}

/** The person's own scroll, or the voice's next move, while the page is still finding the section. */
async function givesWay(): Promise<void> {
  const storage = { section: section("fold", "Storage format"), sight: TALL };
  await atRest();
  const first = window.phoneCard.section({ ...storage, words: "one row per marker" });
  window.phoneCard.unlight();
  expect(await first).toBe("overtaken");
  expect((await pageNow()).lit).toBeNull();

  const older = window.phoneCard.section({ ...storage, words: "one row per marker" });
  const newer = window.phoneCard.section({
    section: section("question", "Which day ships it?"),
    words: "Thursday",
    sight: TALL,
  });
  expect(await older).toBe("overtaken");
  expect(await newer).toMatchObject({ words: "lit" });
  expect((await pageNow()).lit?.inside).toContain("day");

  window.phoneCard.unlight();
  await expect.poll(async () => (await pageNow()).lit).toBeNull();
}

// Once for the file: a card page draws one card for as long as it is loaded, and never hears a second one's frame.
beforeAll(mounted);
afterEach(() => vi.unstubAllGlobals());

/** A sweep of 46 asks took up to 40 s on a loaded runner. */
const SWEEP_MS = 120_000;

test(
  "the phone's card page finds the section the voice named and no other, its folds open and its words lit",
  async () => {
    // Seven sections by three kinds of words, and the figure, which holds none, by two, each at both heights.
    expect(await sweep(true)).toBe((7 * 3 + 2) * 2);
  },
  SWEEP_MS,
);

test(
  "a page that cannot light words finds the same sections and says the words stay unlit",
  async () => {
    // An older Android's web view has no highlights (docs/android.md): the page's own `CSS` says so.
    vi.stubGlobal("CSS", { escape: CSS.escape.bind(CSS), supports: CSS.supports.bind(CSS) });
    expect(await sweep(false)).toBe((7 * 3 + 2) * 2);
  },
  SWEEP_MS,
);

test("a section the page does not draw opens and lights nothing", movesNothingForASectionNotDrawn);

test("the person's scroll or a newer ask overtakes one still being found", givesWay);
