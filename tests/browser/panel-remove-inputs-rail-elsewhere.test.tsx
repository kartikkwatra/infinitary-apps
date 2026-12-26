import { expect, test } from "vitest";
import { windowRemovals } from "./panelRemoveWindow";

// Formal verification, rule 2 on the main window (./panelRemoveWindow.ts),
// for the sequences that start with a move over the rail or elsewhere.
test("a panel is removed only after Remove in its question, for every sequence of up to three inputs starting with a move over the rail or elsewhere", async () => {
  const { checked, sent } = await windowRemovals("rail-elsewhere");
  // 2 × (1 + 12 + 12²) sequences.
  expect(checked).toBe(314);
  for (const request of sent) expect(request).toEqual(["notes"]);
  expect(sent.length).toBeGreaterThan(0);
}, 145_000);
