import { describe, expect, test } from "vitest";
import { NOTE_GOT_IT_LABEL, noteDoneOf, wordedNoteDone } from "./cardLeave.ts";
import { inLanguage } from "./i18n/current.ts";
import * as m from "./i18n/messages.generated.ts";

// INF-11056: the note's Got it button and its rest words were typed English,
// so every language read "Got it" under a translated note.
describe("a live note's button", () => {
  test("reads as it always did in English, Done on an answer and Got it otherwise", () => {
    expect(noteDoneOf("INF-7", false)).toMatchObject({
      label: "Got it",
      restWords: "Got it\u2003the note stays on INF-7's record",
      closesTask: false,
    });
    expect(noteDoneOf(undefined, false)).toMatchObject({
      label: "Got it",
      restWords: "Got it\u2003the note stays saved",
      closesTask: false,
    });
    expect(noteDoneOf("INF-7", true)).toMatchObject({
      label: "Done",
      restWords: "Done\u2003closes INF-7 as answered; the answer stays on its record",
      closesTask: true,
    });
    // An answer note with no task key cannot close anything, so it reads Got it.
    expect(noteDoneOf(undefined, true)).toMatchObject({ label: "Got it", closesTask: false });
  });

  test("is worded in the home's language, beside the facts it was worded from", () => {
    const french = inLanguage("fr", () => noteDoneOf("INF-7", false));
    expect(french.label).toBe(inLanguage("fr", () => m.cardGotIt()));
    expect(french.label).not.toBe(NOTE_GOT_IT_LABEL);
    expect(french.restWords).toBe(inLanguage("fr", () => m.cardGotItRestRecord({ key: "INF-7" })));
    expect(french.said).toEqual({
      label: { m: "cardGotIt" },
      restWords: { m: "cardGotItRestRecord", a: { key: "INF-7" } },
    });
    // The past card saves and the crewmate's read wake names Got it in English.
    expect(inLanguage("fr", () => NOTE_GOT_IT_LABEL)).toBe("Got it");
  });

  test("reads in the window's own language whatever the home's", () => {
    const fromEnglishHome = noteDoneOf("INF-7", false);
    expect(inLanguage("ar", () => wordedNoteDone(fromEnglishHome))).toEqual({
      label: "فهمت",
      restWords: "فهمت\u2003تبقى الملاحظة في سجل INF-7",
    });
    const answer = noteDoneOf("INF-7", true);
    expect(inLanguage("ja", () => wordedNoteDone(answer))).toEqual({
      label: inLanguage("ja", () => m.cardAnswerDone()),
      restWords: inLanguage("ja", () => m.cardAnswerDoneRest({ key: "INF-7" })),
    });
  });

  test("from a home before its facts reads as that home sent it", () => {
    const { said: _, ...older } = noteDoneOf(undefined, false);
    expect(inLanguage("ar", () => wordedNoteDone(older))).toEqual({
      label: "Got it",
      restWords: "Got it\u2003the note stays saved",
    });
  });
});
