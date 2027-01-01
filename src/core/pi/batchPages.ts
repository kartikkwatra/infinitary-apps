import { randomUUID } from "node:crypto";
import { fencedListReminder, fencedSpans } from "@shared/outsideData";
import type { BatchLine } from "../prompts/batchLines";
import type { TaskQueryResult } from "../tasks/taskQuery";
import { morePagesLine, SEARCH_PAGE_BYTES } from "./listPages";
import { listCursor, listNext } from "./taskEntryPages";
import { packWindowPage } from "./windowPages";

/** Reads of the batches kept to continue, the newest. */
const KEPT_READS = 4;

/** What `batches` goes with; any other filter would be dropped in silence. */
const TAKES = new Set(["batches", "project", "key", "limit", "next"]);

/** One page: its lines under their project and part, each named again where a page starts inside it. */
export function renderBatchLines(
  lines: readonly BatchLine[],
  skip: number,
  count: number,
  next: (after: number) => string,
): string {
  const shown = lines.slice(skip, skip + count);
  const after = skip + shown.length;
  // The shell's answer reads this line back (`BATCHES_HEADING`).
  // i18n-exempt: served to the first mate and crew in English
  const text = [`Batches, lines ${skip + 1} to ${after} of ${lines.length}:`];
  let project = "";
  let part = "";
  for (const line of shown) {
    if (line.project !== project) {
      project = line.project;
      part = "";
      text.push(project);
    }
    if (line.part !== part) {
      part = line.part;
      text.push(`${part}:`);
    }
    text.push(`- ${line.text}`);
  }
  const labels = new Set(fencedSpans(text.join("\n")).map((span) => span.label));
  for (const label of labels) text.push(fencedListReminder(label));
  if (after < lines.length) text.push(morePagesLine(next(after)));
  return text.join("\n");
}

type Params = Record<string, unknown> & { batches?: boolean; next?: string; limit?: number };
type Read = { id: string; lines: BatchLine[]; limit?: number };

/**
 * One tool's `batches` reads. The first page keeps the lines it was read from while more remain,
 * and its `next` reads those: the line moves between pages, and a live read would then skip a
 * change or show one twice.
 */
export function batchReads() {
  const kept: Read[] = [];
  const page = async (read: Read, skip: number, limit = read.limit) => {
    const count = Math.min(read.lines.length - skip, limit ?? read.lines.length);
    const drawn = await packWindowPage(
      count,
      (shown) => renderBatchLines(read.lines, skip, shown, (after) => listNext(read.id, after)),
      (text) => Buffer.byteLength(text) <= SEARCH_PAGE_BYTES,
    );
    return drawn;
  };
  return {
    /** The first page of a new read. */
    async first(lines: BatchLine[], limit?: number): Promise<string> {
      const read = { id: randomUUID(), lines, ...(limit === undefined ? {} : { limit }) };
      const { text, count } = await page(read, 0);
      if (count < lines.length) {
        kept.push(read);
        kept.splice(0, kept.length - KEPT_READS);
      }
      return text;
    },
    /** The page a `next` continues with; undefined when it names no kept read of the batches. */
    async next(params: Params): Promise<string | undefined> {
      const at = params.next === undefined ? undefined : listCursor(params.next);
      const read = at && kept.find((one) => one.id === at.cut);
      if (!at || !read || at.skip >= read.lines.length) return undefined;
      const { next: _next, limit, batches: _batches, ...others } = params;
      if (Object.values(others).some((value) => value !== undefined))
        // i18n-exempt: served to the first mate and crew in English
        return "This next continues a read of the batches; give it alone or with limit.";
      return (await page(read, at.skip, limit)).text;
    },
  };
}

/** Why `batches` cannot be read with these filters, or undefined when it can. */
export function batchesRefusal(params: Params): string | undefined {
  const other = Object.keys(params).find((name) => params[name] !== undefined && !TAKES.has(name));
  // i18n-exempt: served to the first mate and crew in English
  return other && `batches goes with project, key and limit only; read it without ${other}.`;
}

/** The lines a home answered; one that answers none cannot read them. */
export function batchLinesOf(result: Pick<TaskQueryResult, "batches">): BatchLine[] {
  // i18n-exempt: served to the first mate and crew as a tool error
  if (!result.batches) throw new Error("The batches cannot be read here.");
  return result.batches;
}
