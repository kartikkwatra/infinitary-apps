import { describe, expect, it } from "vitest";
import { checksLead, checksLeadWords } from "./checkListWords";
import type { NamedCheck } from "./checkNames";
import { inLanguage } from "./i18n/current";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated";
import { wordSaid } from "./i18n/said";
import type { StepWayBack } from "./requiredActions";
import { stepWayBackSaid, stepWayBackWords } from "./stepWaits";

/**
 * The panel library words these two lines by calling their messages, since a
 * lookup by name holds every message in every panel, while a card or the feed
 * keeps the same line as a fact. Both must say the same in every language
 * (INF-21859's approved plan, part "catalog-out": "words, languages and
 * constants stay the same").
 */

describe("a line worded by its message's own call", () => {
  it("says what brings a step back as its fact does, in every language", () => {
    const ways: StepWayBack[] = [
      { kind: "event", event: "App Review answers" },
      { kind: "work", work: ["INF-20959", "INF-16799"] },
      { kind: "tag", tag: "v0.8.*" },
      { kind: "tag" },
    ];
    for (const language of CATALOG_LANGUAGES)
      inLanguage(language, () => {
        for (const way of ways) {
          const fact = stepWayBackSaid(way);
          expect(stepWayBackWords(way), `${language} ${fact?.m}`).toBe(fact && wordSaid(fact));
        }
      });
    expect(stepWayBackWords({ kind: "none" })).toBeUndefined();
    expect(inLanguage("en", () => stepWayBackWords(ways[1] as StepWayBack))).toContain(
      "INF-20959, INF-16799",
    );
  });

  it("says which checks did not pass as its fact does, in every language", () => {
    const check = "Code checks and build (Linux)";
    const leads: [NamedCheck, boolean][] = [
      [{ check, whole: check, more: 0 }, false],
      [{ check, whole: check, more: 0 }, true],
      [{ check, whole: check, more: 1 }, false],
      [{ check, whole: check, more: 4 }, false],
      ...[1, 2, 5, 1234].flatMap((count) =>
        (["failed", "cancelled", "unknown"] as const).map((how): [NamedCheck, boolean] => [
          { count, how },
          false,
        ]),
      ),
    ];
    for (const language of CATALOG_LANGUAGES)
      inLanguage(language, () => {
        for (const [named, running] of leads) {
          const fact = checksLead(named, running);
          expect(checksLeadWords(named, running), `${language} ${fact.m}`).toBe(wordSaid(fact));
        }
      });
  });
});
