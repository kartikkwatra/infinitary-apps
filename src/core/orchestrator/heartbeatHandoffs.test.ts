import { expect, it } from "vitest";
import { duePage } from "./heartbeatHandoffs";
import { IDLE_ROW_MS } from "./standingWork";

// The approved Heartbeat plan requires fair rotation even when a high-impact cause stays unresolved.
it("serves every due cause before repeating one across all three-cause arrival orders and page sizes", () => {
  const cases = [
    { id: "failed-starts", asks: new Set(["request"]), dependants: new Set<string>() },
    { id: "batch-family", asks: new Set<string>(), dependants: new Set(["A", "B"]) },
    { id: "review-notice", asks: new Set<string>(), dependants: new Set<string>() },
  ].map((c) => ({ ...c, since: 0, revisit: true, rows: [] }));
  for (const first of cases)
    for (const second of cases.filter((c) => c !== first)) {
      const third = cases.find((c) => c !== first && c !== second)!;
      for (const cap of [1, 2, 3]) {
        const arrivals = [first, second, third].map((c) => ({
          c,
          last: undefined as number | undefined,
        }));
        const observed = new Set<string>();
        for (let step = 0; observed.size < 3 && step < 3; step++) {
          const now = (step + 1) * IDLE_ROW_MS;
          const remaining = 3 - observed.size;
          const { page, more } = duePage(arrivals, now, cap);
          expect(page).toHaveLength(cap);
          expect(more).toBe(3 - cap);
          for (const { c } of page.slice(0, Math.min(remaining, cap)))
            expect(observed.has(c.id)).toBe(false);
          for (const row of page) {
            observed.add(row.c.id);
            row.last = now;
          }
        }
        expect(observed.size).toBe(3);
      }
    }
});
