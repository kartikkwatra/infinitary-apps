import { describe, expect, it } from "vitest";
import type { BatchLine } from "../prompts/batchLines";
import { bindTool } from "../session/tools";
import { SEARCH_PAGE_BYTES } from "./listPages";
import { LIST_PAGING_RESTART, TASKS_QUERY_TOOL } from "./taskTools";

// Intent: the approved plan for reading the batches (INF-20846): "page a long line as lists do".
// A line reads whole over its pages: every line exactly once, in order, however many lines there
// are, how long they are and how many a page takes, and whatever joined the line meanwhile.

const NEXT = /^More: read with next "([^"]+)" for the next page\.$/m;
const line = (index: number, length: number, part = "In line"): BatchLine => ({
  project: "MTR, meter",
  part,
  text: `MTR-${index}: fits ${"é".repeat(length)}`,
});
const keysOf = (page: string) =>
  [...page.matchAll(/^- MTR-(\d+): /gm)].map((found) => Number(found[1]));

/** The tool over a home whose batches read as `lines`, and every ask that reached it. */
function reading(lines: () => BatchLine[]) {
  const asked: unknown[] = [];
  const tool = bindTool(TASKS_QUERY_TOOL, {
    onQueryTasks: (input) => {
      asked.push(input);
      return { rows: [], total: 0, batches: lines() };
    },
  });
  return { asked, run: async (params: object) => (await tool.run(params as never)).text };
}

describe("a read of the batches over its pages", () => {
  it("gives every line exactly once, in order, for every count, length and limit tried", async () => {
    let paged = 0;
    for (const count of [1, 2, 3, 7, 40])
      for (const length of [0, 150, 1_900, 5_000])
        for (const limit of [undefined, 1, 2, 3, 100]) {
          const lines = Array.from({ length: count }, (_, index) =>
            line(index, length, index % 3 === 0 ? "In line" : "Left out"),
          );
          const { asked, run } = reading(() => lines);
          const seen: number[] = [];
          let page = await run({ batches: true, ...(limit ? { limit } : {}) });
          for (let pages = 1; ; pages += 1) {
            const keys = keysOf(page);
            const setting = JSON.stringify({ count, length, limit, pages });
            expect(keys.length, setting).toBeGreaterThan(0);
            expect(keys.length, setting).toBeLessThanOrEqual(limit ?? count);
            // A line longer than a page is still given whole, alone.
            if (keys.length > 1)
              expect(Buffer.byteLength(page), setting).toBeLessThanOrEqual(SEARCH_PAGE_BYTES);
            expect(page).toContain("\nMTR, meter\n");
            seen.push(...keys);
            const next = NEXT.exec(page)?.[1];
            if (!next) break;
            paged += 1;
            page = await run({ next });
          }
          expect(seen).toEqual(Array.from({ length: count }, (_, index) => index));
          expect(asked).toEqual([{ batches: true }]);
        }
    expect(paged).toBeGreaterThan(100);
  });

  it("keeps the line it was read from while changes join, and starts again once it is let go", async () => {
    let lines = [0, 1, 2, 3].map((index) => line(index, 0));
    const { run } = reading(() => lines);
    const first = await run({ batches: true, limit: 2 });
    lines = [line(9, 0), ...lines];
    const next = NEXT.exec(first)?.[1] as string;
    expect(keysOf(await run({ next }))).toEqual([2, 3]);
    // Four newer reads with lines left push the first one out.
    for (let read = 0; read < 4; read += 1) await run({ batches: true, limit: 2 });
    expect(await run({ next })).toBe(LIST_PAGING_RESTART);
    expect(await run({ batches: true, next })).toBe(LIST_PAGING_RESTART);
  });

  // Intent: the code review of this read: a read that already gave every line has no next to keep,
  // so short reads, such as one task's, never end a longer one still being paged.
  it("keeps an unfinished read through any number of reads that gave every line", async () => {
    let lines = [0, 1, 2, 3].map((index) => line(index, 0));
    const { run } = reading(() => lines);
    const next = NEXT.exec(await run({ batches: true, limit: 2 }))?.[1] as string;
    lines = [line(9, 0)];
    for (let read = 0; read < 4; read += 1)
      expect(keysOf(await run({ batches: true, key: "MTR-9" }))).toEqual([9]);
    expect(keysOf(await run({ next }))).toEqual([2, 3]);
  });

  it("refuses a filter it would drop, and asks the home nothing", async () => {
    const { asked, run } = reading(() => [line(0, 0), line(1, 0)]);
    expect(await run({ batches: true, status: "open" })).toBe(
      "batches goes with project, key and limit only; read it without status.",
    );
    expect(asked).toEqual([]);
    const next = NEXT.exec(await run({ batches: true, limit: 1 }))?.[1] as string;
    expect(await run({ next, status: "open" })).toBe(
      "This next continues a read of the batches; give it alone or with limit.",
    );
    expect(await run({ batches: true, project: "MTR", key: "MTR-1" })).toContain("- MTR-0: fits");
    expect(asked).toEqual([{ batches: true }, { batches: true, project: "MTR", key: "MTR-1" }]);
  });
});
