import type { TaskQueryRow } from "../tasks/taskQuery";
import { LIST_NOTE, MORE_PAGES } from "./listPages";
import { parseTaskEntries } from "./taskEntryPages";
import { type FieldAs, parseTasksFieldPage, type TasksFieldPage } from "./taskFieldPages";

/**
 * A `tasks` answer read back out of its text: the notes an overview
 * (`taskTools.ts`) names its shortened fields with, and the rows its pages
 * make together.
 */

// i18n-exempt: served to the first mate and crewmates, models, never shown
export const OVERVIEW_NOTE =
  "An overview: each field below is one read away with field; nextOffset continues it.";

export type OmittedField = { field: string; as: FieldAs; length: number };

// i18n-exempt: served to the first mate and crewmates, models, never shown
export const SHORT_NOTE = "Empty fields are left out.";
// i18n-exempt: served to the first mate and crewmates, models, never shown
export const SHORT_NAMED = `${SHORT_NOTE} Shortened or left out, whole with field: `;

const OMITTED_FIELD = /^([A-Za-z0-9_]+) as (text|json), (\d+) characters(?:, .+)?$/;

export type ParsedTasksQuery = {
  rows: TaskQueryRow[];
  omitted: OmittedField[];
  /** Fields a short overview shortened or left out, each whole with its own read. */
  shortened: string[];
};

/** The row read: fitting JSON, or an index that names the fields still to page. */
export function parseTasksQueryText(text: string): ParsedTasksQuery {
  if (text === "No tasks match." || text.endsWith(LIST_NOTE))
    return { rows: [], omitted: [], shortened: [] };
  const jsonAt = text.indexOf("\n[");
  if (jsonAt < 0) throw new Error("A task read must include its rows");
  const notes = text.slice(0, jsonAt).split("\n").slice(1);
  const omitted: OmittedField[] = [];
  const shortened: string[] = [];
  for (const line of notes) {
    if (!line || line === OVERVIEW_NOTE || line === SHORT_NOTE) continue;
    if (line.startsWith(SHORT_NAMED)) {
      shortened.push(...line.slice(SHORT_NAMED.length).split(", "));
      continue;
    }
    const match = OMITTED_FIELD.exec(line);
    if (!match) throw new Error("A task read note must name a field");
    omitted.push({ field: match[1]!, as: match[2] as FieldAs, length: Number(match[3]) });
  }
  return {
    rows: JSON.parse(text.slice(jsonAt + 1).replace(MORE_PAGES, "")) as TaskQueryRow[],
    omitted,
    shortened,
  };
}

/**
 * The index read plus every field page, in any order, as the complete rows.
 * A field a short overview shortened stays short unless its pages are given.
 */
export function assembleTasksReads(reads: string[]): TaskQueryRow[] {
  const index = reads.find((read) => !parseTasksFieldPage(read) && !parseTaskEntries(read));
  if (!index) throw new Error("A paged task read needs its row");
  const parsed = parseTasksQueryText(index);
  const pages = new Map<string, TasksFieldPage[]>();
  for (const read of reads) {
    const page = parseTasksFieldPage(read);
    if (!page) continue;
    pages.set(page.field, [...(pages.get(page.field) ?? []), page]);
  }
  const whole = parsed.shortened.flatMap((field) => {
    const page = pages.get(field)?.[0];
    return page ? [{ field, as: page.as, length: page.length }] : [];
  });
  return parsed.rows.map((row) => {
    const filled: Record<string, unknown> = { ...row };
    for (const omitted of [...parsed.omitted, ...whole]) {
      const parts = (pages.get(omitted.field) ?? []).sort((a, b) => a.offset - b.offset);
      if (omitted.length === 0) {
        filled[omitted.field] = omitted.as === "text" ? "" : JSON.parse("null");
        continue;
      }
      let at = 1;
      let text = "";
      for (const part of parts) {
        if (part.offset !== at || part.as !== omitted.as || part.length !== omitted.length) {
          throw new Error(`field ${omitted.field} page does not continue the index`);
        }
        text += part.text;
        at = part.nextOffset ?? part.offset + part.text.length;
      }
      if (at !== omitted.length + 1) throw new Error(`field ${omitted.field} is incomplete`);
      filled[omitted.field] = omitted.as === "json" ? JSON.parse(text) : text;
    }
    return filled as TaskQueryRow;
  });
}
