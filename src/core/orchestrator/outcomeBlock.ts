import { escapeHtml } from "@shared/cardBodyMarkup";
import { type FactDotState, factDotSvg } from "@shared/factDot";
import { type Said, saidMark } from "@shared/i18n/said";

/** Markup ready to place, its words already escaped. */
type Markup = string;

/** One row under the headline: its name, what it says, and that row's own reason. */
export type OutcomeRow = { name: Said; words: Said | Markup; reason?: string };

/**
 * The block a card shows for a second read of it: a headline with its state
 * dot, short rows, the reason, one muted line of facts, and a fold with what
 * was checked. The app's words are saved as facts each reader words in its
 * own language; the model's own words are quoted as it wrote them.
 */
export type OutcomeBlock = {
  state: FactDotState;
  headline: Said;
  rows: OutcomeRow[];
  reason?: string;
  facts: Said[];
  fold?: { summary: Said; parts: Markup[] };
};

/** A model's words with their escaped `code` spans set as code. */
export function quotedWords(text: string): Markup {
  const words = escapeHtml(text.trim()).replace(/`([^`\n]+)`/g, "<code>$1</code>");
  return `<q>${words}</q>`;
}

/** A model's words with their full stop, since the app's own sentence follows them. */
export const asSentence = (words: string): string => {
  const text = words.trim();
  return text && !/[.!?。！？…]$/.test(text) ? `${text}.` : text;
};

/** The most words a reason shows before the rest of it folds. */
export const REASON_WORDS_MAX = 30;

/**
 * A reason as the block shows it: whole up to `REASON_WORDS_MAX` words, else
 * its first sentence with the rest for the fold.
 */
export function shownReason(why: string): { shown: string; rest: string } {
  const text = why.replace(/\s+/g, " ").trim();
  const words = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)].filter(
    (segment) => segment.isWordLike,
  ).length;
  if (words <= REASON_WORDS_MAX) return { shown: text, rest: "" };
  const [first] = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text);
  const shown = first?.segment.trim() ?? text;
  return { shown, rest: text.slice(first?.segment.length ?? text.length).trim() };
}

export function outcomeRows(rows: readonly OutcomeRow[]): Markup {
  if (rows.length === 0) return "";
  const drawn = rows.map(({ name, words, reason }) => {
    const said = typeof words === "string" ? words : saidMark(words);
    const why = reason ? `<p>${quotedWords(reason)}</p>` : "";
    return `<div>${saidMark(name, "dt")}<dd>${said}${why}</dd></div>`;
  });
  return `<dl>${drawn.join("")}</dl>`;
}

/** The block as markup; `attributes` name it as its host's own fragment. It holds no section of its own. */
export function outcomeBlock(block: OutcomeBlock, attributes: string, extra: Markup = ""): Markup {
  const { state, headline, rows, reason, facts, fold } = block;
  return [
    `<section ${attributes} data-state="${state}">`,
    `<div data-inf-outcome-head>${factDotSvg(state)}${saidMark(headline)}</div>`,
    outcomeRows(rows),
    reason ? `<p>${quotedWords(reason)}</p>` : "",
    facts.length > 0
      ? `<p class="inf-muted">${facts.map((fact) => saidMark(fact)).join(" ")}</p>`
      : "",
    fold && fold.parts.length > 0
      ? `<details>${saidMark(fold.summary, "summary")}${fold.parts.join("")}</details>`
      : "",
    extra,
    "</section>",
  ].join("");
}
