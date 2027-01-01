import type { CardSection } from "@shared/cardSectionName";

/**
 * One card holding each kind of section, which the desktop window's page
 * (`card-sections.test.ts`) and a phone's (`phone-card-sections.test.ts`) are
 * both asked for by name: folds in folds, a fold inside a question, two
 * sections of one name, an earlier match of the storage section's words
 * outside every section and a section the card's own styles hide.
 */

const lines = (count: number, words: string) =>
  Array.from({ length: count }, (_, i) => `<p>${words}, line ${i + 1}.</p>`).join("");

// "One row per marker" stands before every section and inside the storage one alone.
export const SECTION_BODY = `
<p>One row per marker, as the plan's first line says.</p>
${lines(8, "What the plan answers")}
<h2 id="changes">What changes</h2>${lines(8, "Each marker keeps its place")}
<details id="builder"><summary>For the <b>builder</b></summary>
  ${lines(6, "Read the store first")}
  <details id="storage"><summary>Storage format</summary>
    <p>One row per marker.</p>${lines(8, "The row keeps its card")}</details>
  <h3 id="migration">Migration</h3>${lines(8, "Older rows stay readable")}
  <h3 id="retired" style="display:none">Retired</h3>
</details>
<fieldset id="day"><legend>Which day ships it?</legend>
  <label><input type="radio" name="day" value="tue"> Tuesday</label>
  <label><input type="radio" name="day" value="thu"> Thursday</label>
  <details id="why"><summary>Why these days</summary>${lines(8, "Tuesday is quiet")}</details>
</fieldset>
<figure id="life" aria-label="A marker's life"><svg viewBox="0 0 750 300" width="100%"><text x="10" y="40">moved</text></svg></figure>
<h2 id="again">What changes</h2>${lines(40, "Nothing changes on the phone")}
`;

export type ListedSection = { id: string; section: CardSection; opens: string[]; holds?: string };
export const section = (kind: CardSection["kind"], name: string, nth = 1, of = 1): CardSection => ({
  kind,
  name,
  nth,
  of,
});
/** The card's sections as a person reads them: the folds each needs open, and words it holds. */
export const SECTIONS: readonly ListedSection[] = [
  {
    id: "changes",
    section: section("heading", "What changes", 1, 2),
    opens: [],
    holds: "keeps its place, line 2",
  },
  {
    id: "builder",
    section: section("fold", "For the builder"),
    opens: ["builder"],
    holds: "store first, line 2",
  },
  {
    id: "storage",
    section: section("fold", "Storage format"),
    opens: ["builder", "storage"],
    holds: "one row per marker",
  },
  {
    id: "migration",
    section: section("heading", "Migration"),
    opens: ["builder"],
    holds: "stay readable, line 2",
  },
  {
    id: "day",
    section: section("question", "Which day ships it?"),
    opens: [],
    holds: "Thursday",
  },
  {
    id: "why",
    section: section("fold", "Why these days"),
    opens: ["why"],
    holds: "is quiet, line 2",
  },
  { id: "life", section: section("figure", "A marker's life"), opens: [] },
  {
    id: "again",
    section: section("heading", "What changes", 2, 2),
    opens: [],
    holds: "on the phone, line 2",
  },
];
/** Words standing in the card's opening alone, outside every section. */
export const OUTSIDE = "as the plan's first line says";

export type DrawnNow = { open: string[]; lit: { words: string; inside: string[] } | null };

/** Read inside the card's frame: the folds open there, and the words lit with every element of an id holding them. */
export const drawnNow = (): DrawnNow => {
  const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0] as Range | undefined;
  const inside: string[] = [];
  for (let at = range?.startContainer.parentElement ?? null; at; at = at.parentElement)
    if (at.id) inside.push(at.id);
  // A highlight may hold static ranges, which cannot say their own words.
  const words = range ? document.createRange() : null;
  if (range && words) {
    words.setStart(range.startContainer, range.startOffset);
    words.setEnd(range.endContainer, range.endOffset);
  }
  return {
    open: [...document.querySelectorAll("details")].filter((d) => d.open).map((d) => d.id),
    lit: words ? { words: words.toString(), inside } : null,
  };
};
