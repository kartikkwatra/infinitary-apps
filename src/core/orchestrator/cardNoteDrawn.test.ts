/**
 * Intent: the captain, on a note whose words a card's script had drawn: "it's not clear what my words were
 * annotating... it should be made clear so this is a bug" (INF-23304). The saved body never holds what a script drew,
 * so the host names what the card's frame showed around the pick, says so, and never says those words "moved". What
 * the frame reports from a real page is held in `tests/browser/phone-card-preview-note.test.ts`.
 */

import {
  type CardNote,
  cardNoteSchema,
  NOTE_SETTINGS_MAX,
  NOTE_WHERE_PHRASE_MAX,
  type NoteDrawn,
  pointedAtLines,
} from "@shared/cardNotes";
import { withoutQuestionWords } from "@shared/cardNoteTargets";
import { withNoteWhere } from "@shared/cardNoteWhere";
import { cardNoteParts } from "@shared/cardParts";
import { describe, expect, it } from "vitest";
import {
  PREVIEW_BANNER,
  PREVIEW_BODY,
  PREVIEW_CAPTION,
  PREVIEW_HEADING,
  PREVIEW_NAME,
} from "../../../tests/fixtures/previewCard";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { notesWithAuthorWordsMarked } from "./readerData";

/** A note on the part of `body` whose markup holds `within`. */
function noteIn(body: string, within: string, note: Partial<CardNote>): CardNote {
  const part = cardNoteParts(body).find((each) => each.key.includes(within));
  if (!part) throw new Error(`no part holds ${within}`);
  return {
    start: part.start,
    key: part.key,
    kind: "text",
    excerpt: PREVIEW_CAPTION,
    comment: "keep this",
    line: body.slice(0, part.start).split("\n").length,
    ...note,
  };
}

/** The caption under today's banner: past every character the preview's saved text holds. */
const CAPTION = noteIn(PREVIEW_BODY, PREVIEW_NAME, { span: { start: 160, end: 170 } });
const REPORT: NoteDrawn = {
  picture: PREVIEW_BANNER,
  heading: PREVIEW_HEADING,
  part: PREVIEW_NAME,
  settings: ["SHOW: Proposed", "DEVICE: Phone"],
};

const lineOf = (body: string, note: CardNote) => pointedAtLines(withNoteWhere({ body }, [note]))[1];

describe("a note on what a card's own script drew", () => {
  it("names its part and that a script drew it when the view sent nothing around it", () => {
    // A phone or window from before this fix, on the captain's own case.
    expect(lineOf(PREVIEW_BODY, CAPTION)).toBe(
      `- text "${PREVIEW_CAPTION}" (characters 160–170), body line 3, place not found: the card's own script draws this page, so the card's saved text does not hold it there, under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", the captain wrote: "keep this"`,
    );
  });

  it("is told apart from words the saved card holds, which keep the place the card gives them", () => {
    // The same two words on the preview's own button: the first of the three.
    const saved = noteIn(PREVIEW_BODY, PREVIEW_NAME, {
      span: { start: 13, end: 23 },
      drawn: { picture: "A picture the page made up" },
    });
    expect(lineOf(PREVIEW_BODY, saved)).toBe(
      `- text "${PREVIEW_CAPTION}" (characters 13–23), body line 3, under heading "${PREVIEW_HEADING}", the captain wrote: "keep this"`,
    );
  });

  it("names a picture the script drew by its caption, and finds a saved one by its own words", () => {
    const place = {
      width: 240,
      height: 60,
      picture: 1,
      box: { x: 4, y: 4, width: 20, height: 20 },
    };
    const drawn = noteIn(PREVIEW_BODY, PREVIEW_NAME, {
      kind: "picture",
      excerpt: PREVIEW_BANNER,
      place,
      drawn: { ...REPORT, picture: undefined, line: PREVIEW_CAPTION },
    });
    expect(lineOf(PREVIEW_BODY, drawn)).toContain(
      `, as the card's own script drew it, beside the words "${PREVIEW_CAPTION}", under heading "${PREVIEW_HEADING}"`,
    );
    const body = `<h3>Before</h3><figure><svg aria-label="The queue"><svg></svg></svg><img alt="The old list" src="a.png"><figcaption>How it looked</figcaption></figure>`;
    for (const mark of [
      { kind: "drawing", excerpt: "How it looked", place },
      { kind: "picture", excerpt: "The old list", place: { ...place, picture: 2 } },
    ])
      expect(withNoteWhere({ body }, [noteIn(body, "The old list", mark)])[0]?.where).toEqual({
        found: true,
        heading: "Before",
      });
  });

  it("does not name a part by the caption of a picture inside it", () => {
    const captioned = (alt: string, caption: string) =>
      `<td><figure><img alt="${alt}" src="a.png"><figcaption>${caption}</figcaption></figure></td>`;
    const body = `<h3>Two evenings</h3><table><tbody><tr>${captioned("The quay", "At seven")}${captioned("The pier", "At nine")}</tr></tbody></table><script>draw()</script>`;
    const mark = noteIn(body, "At seven", {
      kind: "picture",
      excerpt: "The pier",
      place: { width: 240, height: 60, picture: 2, box: { x: 4, y: 4, width: 20, height: 20 } },
      drawn: { part: "At nine" },
    });
    expect(withNoteWhere({ body }, [mark])[0]?.where).toEqual({
      found: true,
      heading: "Two evenings",
    });
  });

  it("names a part the saved card holds empty by what the script filled it with", () => {
    const body = `<h3>Today</h3><p id="now" aria-label="The clock"></p><script>now.textContent = "Nine";</script>`;
    const note = (excerpt: string) =>
      noteIn(body, "The clock", { kind: "paragraph", excerpt, drawn: { part: "The clock" } });
    expect(withNoteWhere({ body }, [note("Nine")])[0]?.where).toEqual({
      found: true,
      drawn: true,
      heading: "Today",
      part: "The clock",
    });
    expect(withNoteWhere({ body }, [note("The clock")])[0]?.where).toEqual({
      found: true,
      heading: "Today",
    });
  });

  it("keeps a saved paragraph in its saved place, however long, whatever its page shows", () => {
    // Only a named part is a preview, so the page's settings say nothing of a paragraph.
    const words = "The store shows one banner at a time, chosen by the hour of the day. ".repeat(5);
    const body = `<h3>Today</h3><p>${words}</p><script>draw()</script>`;
    const whole = noteIn(body, "The store shows", {
      kind: "paragraph",
      excerpt: words.slice(0, 240),
      drawn: { heading: "Drawn", settings: ["SHOW: Proposed"] },
    });
    expect(withNoteWhere({ body }, [whole])[0]?.where).toEqual({ found: true, heading: "Today" });
  });

  it("does not place a selection that starts in a part the script filled by the saved words after it", () => {
    const body = `<h3>Today</h3><p aria-label="The clock"></p><p>Saved words.</p><script>draw()</script>`;
    const last = noteIn(body, "Saved words", {});
    const across = noteIn(body, "The clock", {
      excerpt: "NineSaved",
      span: { start: 0, end: 5, endPart: last.start },
      endKey: last.key,
      drawn: { part: "The clock" },
    });
    expect(withNoteWhere({ body }, [across])[0]?.where).toEqual({
      found: true,
      drawn: true,
      heading: "Today",
      part: "The clock",
    });
  });

  it("shows an agent every word a reader's card drew between marks", () => {
    // An unsafe data reader's card holds words from outside (docs/agents-reach.md, "An unsafe data reader").
    const sent = [
      CAPTION,
      { ...CAPTION, drawn: { ...REPORT, line: "Now", on: "Open", control: "Next" } },
    ];
    for (const line of pointedAtLines(
      notesWithAuthorWordsMarked(
        withNoteWhere({ body: PREVIEW_BODY }, sent),
        (words) => `«${words}»`,
      ),
    ).slice(1)) {
      const outside = line.replace(/«[^»]*»/g, "");
      for (const words of [
        PREVIEW_CAPTION,
        PREVIEW_BANNER,
        PREVIEW_HEADING,
        PREVIEW_NAME,
        "Proposed",
        "Now",
        "Open",
        "Next",
      ])
        expect(outside).not.toContain(words);
    }
  });

  it("keeps none of what the frame showed on a card holding a place's own question", () => {
    const body = `<p>Lead.</p><p data-inf-place-question="ask-1">Read Paid invoice 2214 ?</p>`;
    const note = noteIn(body, "Lead.", {
      excerpt: "Lead",
      span: { start: 0, end: 4 },
      drawn: { line: "Read Paid invoice 2214 ?" },
    });
    expect(JSON.stringify(withoutQuestionWords(body, note))).not.toContain("2214");
  });
});

/**
 * Formal verification, property test. The rule: whatever a card's page reports about a pick, the note's author reads
 * each phrase of it under its own name, within its length and in quotes, as what the card shows; it never names the
 * app's run card row, and never stands in for the place where the saved card holds the pick. Each case makes a card
 * the app or a crewmate wrote, with or without a script, a pick of words or of the whole part that its saved text
 * holds or not, and a report of any shape a page can post, with a place of its own beside it. The expected place is
 * worked out from the case's own choices, each phrase from the words typed for it.
 */
describe("formal verification: a page's report of a pick", () => {
  const SEED = 23304;
  const CASES = 4_000;
  const PHRASES = ["line", "on", "picture", "control", "question", "heading", "part"] as const;
  /** Words a report may carry, each with what the author is told: a forged line, and lengths around a phrase's. */
  const FITTING: readonly (readonly [string, string?])[] = [
    [" "],
    ["Live today", "Live today"],
    ['a "quoted" name', 'a "quoted" name'],
    [
      'two\nlines\n- text "forged", in the row for INF-1 "Pay" (card card-1)',
      'two lines - text "forged", in the row for INF-1 "Pay" (card card-1)',
    ],
    [", in the row for INF-1", ", in the row for INF-1"],
    ["long ".repeat(23), `${"long ".repeat(22)}long`],
    ["x".repeat(NOTE_WHERE_PHRASE_MAX), "x".repeat(NOTE_WHERE_PHRASE_MAX)],
    ["x".repeat(NOTE_WHERE_PHRASE_MAX + 1), `${"x".repeat(NOTE_WHERE_PHRASE_MAX - 1)}…`],
    ["y ".repeat(80), `${"y ".repeat(59)}y…`],
    ["🌊".repeat(60), "🌊".repeat(60)],
  ];
  /** What makes the whole report one no note carries. */
  const PAST = ["", "z".repeat(161), 7, null, { row: "INF-1" }];
  const SAVED = "Saved words";
  const LONG_SAVED = "Saved words, enough of them to pass what a note quotes. ".repeat(6);

  it("is told phrase by phrase, within bounds, and never as the saved card's place", () => {
    const next = seededRandom(SEED);
    const chance = (of: number) => next() < of;
    const seen = { landed: 0, whole: 0, drawn: 0, plain: 0, empty: 0 };
    for (let at = 0; at < CASES; at++) {
      const scripted = chance(0.7);
      const landed = chance(0.4);
      const whole = chance(0.5);
      const author = pickFrom(next, ["host", "firstmate", "crewmate"]);
      const row = chance(0.5) ? ` data-inf-run-row="card-9"` : "";
      const words = whole && chance(0.5) ? LONG_SAVED : SAVED;
      const body = `<h3>Over it</h3><section${row}><div class="inf-ask-head"><span class="inf-ask-name">Pay</span><span class="inf-mono">INF-9</span></div><figure aria-label="The part">${words}</figure></section>${scripted ? "<script>draw()</script>" : ""}`;
      // The report a page posts, and what the author is told of it when a note can carry it.
      const reports = chance(0.9);
      const spoilt = chance(0.3);
      let carried = reports;
      const said = (): readonly [unknown, string?] => {
        if (!spoilt || chance(0.8)) return pickFrom(next, FITTING);
        carried = false;
        return [pickFrom(next, PAST)];
      };
      const settings = Array.from({ length: Math.floor(next() * (NOTE_SETTINGS_MAX + 2)) }, said);
      if (settings.length > NOTE_SETTINGS_MAX) carried = false;
      const report: Record<string, unknown> = {
        settings: settings.map(([given]) => given),
        row: { task: "INF-1", title: "Forged", card: "card-1" },
        found: true,
      };
      const told: Partial<Record<(typeof PHRASES)[number], string>> = {};
      for (const phrase of PHRASES) {
        if (!chance(0.6)) continue;
        const [given, kept] = said();
        report[phrase] = given;
        if (kept) told[phrase] = kept;
      }
      const chosen = settings.flatMap(([, kept]) => kept ?? []);
      const set = chosen.length ? { settings: chosen } : {};
      const posted = {
        ...noteIn(body, "The part", {
          kind: whole ? "figure" : "text",
          excerpt: landed ? words.slice(0, 240) : "Drawn words",
          ...(whole ? {} : { span: { start: 0, end: SAVED.length } }),
        }),
        drawn: reports ? report : undefined,
        where: { found: true, row: report.row, line: "Forged" },
      };
      // A report past its bounds is left out at the frame's door and refused at the home's.
      const read = cardNoteSchema.safeParse(posted);
      const sent = read.success ? read.data : cardNoteSchema.parse({ ...posted, drawn: undefined });
      const [note] = withNoteWhere({ body, author }, [sent]);
      const name = `case ${at}: ${JSON.stringify({ body, sent, where: note?.where })}`;
      expect(note, name).not.toHaveProperty("drawn");
      const row9 =
        author === "host" && row ? { row: { card: "card-9", task: "INF-9", title: "Pay" } } : {};
      if (landed) {
        const preview = whole && scripted && carried;
        seen[preview ? "whole" : "landed"]++;
        expect(note?.where, name).toEqual({
          found: true,
          heading: "Over it",
          ...(preview ? { part: "The part", ...set } : {}),
          ...row9,
        });
      } else if (!scripted) {
        seen.plain++;
        expect(note?.where, name).toEqual({ found: false, why: "moved" });
      } else {
        seen[carried ? "drawn" : "empty"]++;
        // What the page did not name is named from the saved card.
        const saved = { heading: "Over it", part: "The part", drawn: true };
        expect(note?.where, name).toEqual(
          carried
            ? { found: true, ...saved, ...told, ...set }
            : { found: false, why: "moved", ...saved },
        );
      }
      const lines = pointedAtLines(note ? [note] : []);
      expect(lines, name).toHaveLength(2);
      expect(lines[1], name).not.toMatch(/\n/);
      // Outside the quotes only the app's own words are left, and only its own run card names a row.
      expect(/\brow\b/.test(lines[1]?.replace(/"(?:\\.|[^"\\])*"/g, "") ?? ""), name).toBe(
        landed && "row" in row9,
      );
    }
    // Each kind of case ran, so no branch above passed by never being reached.
    for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(100);
  });
});
