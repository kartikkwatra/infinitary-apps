/**
 * A label's words led by a capital (design skill, CONTENT FUNDAMENTALS,
 * "Labels"). A word that also stands inside a sentence is kept in lowercase,
 * so the label that shows it alone leads it here. A script with no capitals
 * is unchanged.
 */
export function sentenceCase(words: string): string {
  const [first = "", ...rest] = words;
  return first.toLocaleUpperCase() + rest.join("");
}
