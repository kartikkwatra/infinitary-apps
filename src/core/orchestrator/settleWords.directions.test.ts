import { directionAsksIn } from "@shared/knowledge";
import { describe, expect, it } from "vitest";
import { mergedLine, pendingMergeLine } from "./settleWords";

/**
 * The host's merge lines name a direction by its id alone (the captain:
 * "unify them to just render the direction as a link ... we never need to
 * render the full content as text"), and keep the revision they read, so the
 * id's link still shows those words once the direction is revised
 * (docs/knowledge.md, "Directions a card names").
 */

const READ = { id: "d-k0ymxe", revision: 2 };
const START = { id: "d-k0ymxe", revision: 2, item: "1" };

/** A line's words as a person reads them, one row per line break. */
const rows = (line: string) => line.split("<br>").map((row) => row.replace(/<[^>]*>/g, "").trim());

describe("a merge line under a direction", () => {
  it("says which direction it merges under before the merge, and quotes nothing", () => {
    const line = pendingMergeLine("task", READ);
    expect(rows(line)).toEqual([
      "Merges on its own\u2003the app merges it once its checks pass.",
      "Under your direction d:d-k0ymxe.",
    ]);
    expect(directionAsksIn(line)[0]).toEqual({ id: "d:d-k0ymxe", revision: 2 });
  });

  it("says the same after the merge", () => {
    const line = mergedLine({ at: Date.UTC(2026, 11, 28, 9), onItsOwn: true, direction: READ });
    expect(rows(line)[1]).toBe("Under your direction d:d-k0ymxe.");
    expect(directionAsksIn(line)[0]).toEqual({ id: "d:d-k0ymxe", revision: 2 });
  });

  it("keeps the revision of the direction that set the task's merging at its start", () => {
    const merged = { at: Date.UTC(2026, 11, 28, 9), onItsOwn: true, start: START };
    for (const line of [pendingMergeLine("task", undefined, START), mergedLine(merged)])
      expect(directionAsksIn(line)[0]).toEqual({ id: "d:d-k0ymxe", revision: 2 });
  });
});
