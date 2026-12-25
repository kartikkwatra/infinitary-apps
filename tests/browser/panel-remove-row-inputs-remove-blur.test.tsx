import { expect, test } from "vitest";
import { rowRemovals } from "./panelRemoveRow";

// Formal verification, rule 2 on a Settings → Panels row (./panelRemoveRow.ts),
// for the sequences that start with Remove or the window losing focus.
test("a Settings → Panels row removes its panel only after Remove in its question, for every sequence of up to three inputs starting with Remove or the window losing focus", async () => {
  const { checked, sent } = await rowRemovals("remove-blur");
  // 2 × (1 + 10 + 10²) sequences.
  expect(checked).toBe(222);
  for (const request of sent) expect(request).toEqual(["notes"]);
  expect(sent.length).toBeGreaterThan(0);
}, 160_000);
