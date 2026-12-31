import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openDatabase } from "./db";

// A disk-backed statement journal can block the main thread while macOS
// reserves disk space (INF-20384's measured freezes in record writes).
it("sets SQLite temporary storage to memory for the statement journal", () => {
  const db = openDatabase(scratchDir("infinitary-db-undo-"));
  try {
    // SQLite reads back 2 for MEMORY; 0, its build default, lets the journal spill to disk.
    expect(db.pragma("temp_store", { simple: true })).toBe(2);
  } finally {
    db.close();
  }
});
