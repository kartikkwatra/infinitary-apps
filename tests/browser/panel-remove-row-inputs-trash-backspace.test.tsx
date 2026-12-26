import { expect, test } from "vitest";
import { rowRemovals } from "./panelRemoveRow";

// Formal verification, rule 2 on a Settings → Panels row (./panelRemoveRow.ts),
// for the sequences that start with its Remove button or ⌫.
test("a Settings → Panels row removes its panel only after Remove in its question, for every sequence of up to three inputs starting with its Remove button or ⌫", async () => {
  const { checked, sent } = await rowRemovals("trash-backspace");
  // 2 × (1 + 10 + 10²) sequences.
  expect(checked).toBe(222);
  for (const request of sent) expect(request).toEqual(["notes"]);
  expect(sent.length).toBeGreaterThan(0);
}, 150_000);
