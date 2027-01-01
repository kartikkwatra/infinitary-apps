import { cardSections } from "./cardBodySections";
import { type FindSpan, findMatches } from "./cardFind";
import { type CardSection, sameSection } from "./cardSectionName";
import { wordSaidBody } from "./i18n/said";
import { appBodyOf } from "./welcome";

/**
 * What a desktop window and a phone's card page both decide when they bring a
 * section into view (docs/live-voice/sections.md): which section the page
 * draws, which words of it to light and where the card scrolls to.
 */

/**
 * The section of a saved body as the card's page names it: a body the app
 * words in the reader's language draws the same sections in the same order by
 * other names. Undefined when the saved body holds no such section.
 */
export function drawnSection(body: string, section: CardSection): CardSection | undefined {
  const saved = cardSections(body);
  const at = saved.findIndex((each) => sameSection(each, section));
  if (at < 0) return undefined;
  const worded = appBodyOf(body) ?? wordSaidBody(body).body;
  if (worded === body) return saved[at];
  const drawn = cardSections(worded);
  return drawn.length === saved.length ? drawn[at] : undefined;
}

/** The first place a phrase appears whole inside a section's own words, `within` being their place in `text`. */
export function matchInSection(
  text: string,
  words: string,
  within: FindSpan,
): FindSpan | undefined {
  return findMatches(text, words).find(
    (span) => span.start >= within.start && span.end <= within.end,
  );
}

/**
 * Where the card scrolls to: the section's top, or as far on as the lit
 * phrase needs to be whole in sight when it sits below the first screen.
 */
export function sectionTop(
  section: { top: number },
  phrase: { top: number; height: number } | undefined,
  /** How much of the page is in sight at once, in the page's own pixels. */
  sight: number,
): number {
  if (!phrase) return section.top;
  return Math.max(section.top, Math.min(phrase.top, phrase.top + phrase.height - sight));
}
