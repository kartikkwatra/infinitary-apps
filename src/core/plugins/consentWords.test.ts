import { inLanguage } from "@shared/i18n/current";
import { PSEUDO_LANGUAGES } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import { CATALOG_LANGUAGES } from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { panelConsentBody } from "./consentWords";

/**
 * The record's views 1.5 (docs/ui-plugins.md): a panel that reads the captain's cards, answers,
 * threads or messages asks first, and its consent card names them in the
 * captain's words, in every language the catalog ships.
 */
const SOURCE = { author: "Acme", spec: "/panels/choices", folder: true };
const CARD_VIEWS = {
  v_cards_v1: m.panelViewCards,
  v_card_answers_v1: m.panelViewCardAnswers,
  v_card_threads_v1: m.panelViewCardThreads,
  v_captain_messages_v1: m.panelViewCaptainMessages,
} as const;

function consentFor(language: string): string {
  return inLanguage(language, () =>
    panelConsentBody({
      source: SOURCE,
      capabilities: { sql: Object.keys(CARD_VIEWS) as (keyof typeof CARD_VIEWS)[] },
    }),
  );
}

describe("a panel's consent card for the card views", () => {
  it("names your cards, answers, threads and messages to the first mate in English", () => {
    const body = consentFor("en");
    expect(body).toContain(
      "Your cards and what you chose on them, your answers on cards, the threads under your cards and your messages to the first mate",
    );
  });

  it("names each card view in the card's own language, never by its view name, in every catalog language", () => {
    const languages = CATALOG_LANGUAGES.filter(
      (tag) => !(PSEUDO_LANGUAGES as readonly string[]).includes(tag),
    );
    expect(languages).toContain("de");
    for (const language of languages) {
      const reads = consentFor(language).split("</dt><dd>")[2]?.split("</dd>")[0] ?? "";
      for (const [view, words] of Object.entries(CARD_VIEWS)) {
        const named = inLanguage(language, () => words());
        // Each language words it once, in the catalog's own words for that view.
        expect(reads.toLowerCase(), `${language} ${view}`).toContain(named.toLowerCase());
        if (language !== "en")
          expect(named, `${language} ${view}`).not.toBe(inLanguage("en", () => words()));
        expect(reads, language).not.toContain(view);
      }
    }
    expect(consentFor("de")).toContain("deine Antworten auf Karten");
  });
});
