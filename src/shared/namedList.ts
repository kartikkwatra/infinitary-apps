import { formatList } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * How a list reads in a sentence (docs/named-lists.md): a sentence names a
 * few and counts the rest, and the view that draws it opens every name as a
 * row. The one owner of how many a sentence names; the phones read the number
 * from their generated contract and the shape from `PhoneFormats.fewNames`.
 * Text served to a model keeps every name and never comes through here.
 */
export const NAMES_IN_SENTENCE = 3;

/** How many names a sentence leaves out, so its view offers them all as rows. */
export function namesLeftOut(names: readonly string[]): number {
  return Math.max(0, names.length - NAMES_IN_SENTENCE);
}

/** The names as a sentence says them: `a, b and c`, or `a, b, c and 32 more`. */
export function fewNames(names: readonly string[]): string {
  const more = namesLeftOut(names);
  if (more === 0) return formatList(names);
  return formatList([...names.slice(0, NAMES_IN_SENTENCE), m.uiNamesMore({ count: more })]);
}

/** One sentence of a view and, only when it leaves names out, every name it stands for. */
export type NamedLine = { text: string; rows?: readonly string[] };

/**
 * A sentence worded around a list. `rows` words each name for its row, such
 * as a key with its title, when a row has room for more than the sentence.
 */
export function namedLine(
  names: readonly string[],
  say: (few: string) => string,
  rows: readonly string[] = names,
): NamedLine {
  const text = say(fewNames(names));
  return namesLeftOut(names) > 0 ? { text, rows } : { text };
}

/**
 * Whole sentences about one thing, such as what each wait waits for: three,
 * then how many more, with `rows` telling every one.
 */
export function fewSentences(
  sentences: readonly string[],
  join: string,
  rows: readonly string[] = sentences,
): NamedLine {
  const more = namesLeftOut(sentences);
  if (more === 0) return { text: sentences.join(join) };
  const text = [...sentences.slice(0, NAMES_IN_SENTENCE), m.uiNamesMore({ count: more })];
  return { text: text.join(join), rows };
}

/** The lines as one text, for a reader with no rows to open. */
export function namedLinesText(lines: readonly NamedLine[]): string {
  return lines.map((line) => line.text).join(" ");
}
