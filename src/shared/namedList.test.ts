import { describe, expect, it } from "vitest";
import { inLanguage } from "./i18n/current";
import { formatNumber } from "./i18n/format";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated";
import { fewNames, fewSentences, namedLine, namedLinesText } from "./namedList";

/**
 * The ask these serve: a list in a sentence shows a few names and a count, never one long run of
 * text, and its view opens the rest (docs/named-lists.md).
 */
const keys = (count: number) => Array.from({ length: count }, (_, at) => `WEB-${101 + at}`);
const say = (few: string) => `Waiting on ${few}.`;

describe("a list named in a sentence", () => {
  it("names up to three whole, and three and how many more past that", () => {
    expect(fewNames([])).toBe("");
    expect(fewNames(keys(1))).toBe("WEB-101");
    expect(fewNames(keys(2))).toBe("WEB-101 and WEB-102");
    expect(fewNames(keys(3))).toBe("WEB-101, WEB-102 and WEB-103");
    expect(fewNames(keys(4))).toBe("WEB-101, WEB-102, WEB-103 and 1 more");
    expect(fewNames(keys(35))).toBe("WEB-101, WEB-102, WEB-103 and 32 more");
  });

  it("offers rows only where the sentence leaves a name out, worded for a row", () => {
    expect(namedLine(keys(3), say)).toEqual({ text: "Waiting on WEB-101, WEB-102 and WEB-103." });
    const titled = keys(4).map((key) => `${key} Light the buoys`);
    expect(namedLine(keys(4), say, titled)).toEqual({
      text: "Waiting on WEB-101, WEB-102, WEB-103 and 1 more.",
      rows: titled,
    });
  });

  it("tells whole sentences the same way, and reads lines on as one text", () => {
    const told = keys(5).map((key) => `Waiting on ${key}`);
    expect(fewSentences(told.slice(0, 2), "; ")).toEqual({
      text: "Waiting on WEB-101; Waiting on WEB-102",
    });
    expect(fewSentences(told, "; ")).toEqual({
      text: "Waiting on WEB-101; Waiting on WEB-102; Waiting on WEB-103; 2 more",
      rows: told,
    });
    expect(namedLinesText([{ text: "Drop WEB-1?" }, { text: "It stays.", rows: told }])).toBe(
      "Drop WEB-1? It stays.",
    );
  });

  // A rule for every length, so every one is tried: the names a sentence shows plus the number it
  // counts equal the whole list, and the rows hold every name exactly once, in order.
  it("accounts for every name at every length, in every language", () => {
    for (const language of CATALOG_LANGUAGES) {
      inLanguage(language, () => {
        for (let count = 0; count <= 40; count += 1) {
          const names = keys(count);
          const line = namedLine(names, (few) => few);
          const shown = names.filter((name) => line.text.includes(name));
          const counted = count - shown.length;
          expect(shown, `${language} ${count}`).toEqual(names.slice(0, 3));
          if (counted === 0) expect(line.rows, `${language} ${count}`).toBeUndefined();
          else {
            const said = names.reduce((text, name) => text.replace(name, ""), line.text);
            expect(said, `${language} ${count}`).toContain(formatNumber(counted));
            expect(line.rows, `${language} ${count}`).toEqual(names);
          }
        }
      });
    }
  });
});
