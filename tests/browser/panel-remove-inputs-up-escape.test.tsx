import { expect, test } from "vitest";
import { windowRemovals } from "./panelRemoveWindow";

// Formal verification, rule 2 on the main window (./panelRemoveWindow.ts),
// for the sequences that start with letting go or Escape.
test("a panel is removed only after Remove in its question, for every sequence of up to three inputs starting with letting go or Escape", async () => {
  const { checked, sent } = await windowRemovals("up-escape");
  // 2 × (1 + 12 + 12²) sequences.
  expect(checked).toBe(314);
  for (const request of sent) expect(request).toEqual(["notes"]);
  expect(sent.length).toBeGreaterThan(0);
}, 160_000);
