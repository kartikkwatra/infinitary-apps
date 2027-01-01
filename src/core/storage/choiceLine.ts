/**
 * How the record tells the "Filed from your choice" line of work filed from
 * the captain's choice, and the card it quotes: read by the agents' by-key
 * read (`servedChoiceLines`) and their SQL views (`agentViewSql`), which must
 * hold back at least every line the by-key read marks. Both writers of the
 * line are in `TaskCapture` (`saveOrigin`, `carryStartAgain`).
 */

/** The message the line is saved as (`originNoteSaid`). */
export const CHOICE_LINE = "recordNoteTaskFiledFromChoice";

/**
 * The card's id on the copy of the line Start again writes on its fresh task,
 * which saves no origin of its own.
 */
export const ORIGIN_CARD_KEY = "originCard";

/**
 * How the line opens on a copy saved before lines kept their message, which
 * holds neither the message nor an origin. Those lines never change, so this
 * stays as they were written whatever the catalog says since.
 */
// i18n-exempt: matched against saved English lines, never shown
export const UNSAID_CHOICE_OPENING = 'Filed from your choice "';

const field = (event: string, path: string) =>
  // i18n-exempt: SQL, never shown to a person
  `CASE WHEN json_valid(${event}.data_json) THEN json_extract(${event}.data_json, '${path}') END`;

/** Whether a `task_events` row is that line. */
export function isChoiceLine(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `(${event}.kind = 'note' AND (substr(${event}.text, 1, ${UNSAID_CHOICE_OPENING.length}) = '${UNSAID_CHOICE_OPENING}'
      OR ${field(event, "$.origin.kind")} = 'chose' OR ${field(event, "$.said.m")} = '${CHOICE_LINE}'))`;
}

/** The id of the card the line quotes, null where the row names none. */
export function choiceLineCard(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `COALESCE(${field(event, "$.origin.cardId")}, ${field(event, `$.${ORIGIN_CARD_KEY}`)})`;
}
