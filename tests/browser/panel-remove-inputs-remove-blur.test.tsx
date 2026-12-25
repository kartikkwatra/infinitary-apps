import { expect, test } from "vitest";
import { windowRemovals } from "./panelRemoveWindow";

// Formal verification, rule 2 on the main window (./panelRemoveWindow.ts),
// for the sequences that start with Remove or the window losing focus.
test("a panel is removed only after Remove in its question, for every sequence of up to three inputs starting with Remove or the window losing focus", async () => {
  const { checked, sent } = await windowRemovals("remove-blur");
  // 2 × (1 + 12 + 12²) sequences.
  expect(checked).toBe(314);
  for (const request of sent) expect(request).toEqual(["notes"]);
  expect(sent.length).toBeGreaterThan(0);
}, 140_000);
