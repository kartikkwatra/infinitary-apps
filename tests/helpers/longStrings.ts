import { afterAll, beforeAll } from "vitest";
import { freshDatabase } from "./database";
import { collect } from "./spentMemory";
import { watchStatements } from "./statementRuns";

const LONG_STRING = 1024 ** 2;

/** How much the database may hand over in long strings before what is let go of is collected. */
const COLLECT_EVERY = 64 * 1024 ** 2;

/**
 * For a file whose tests keep rows of many megabytes: counts each long string the database is given
 * or hands back, and collects as they reach `COLLECT_EVERY`. One step of the app reads the same row
 * many times over, and V8's own collection keeps every string made while it marks, so such a step
 * left over a gigabyte of dead ones, which no call between steps can reach.
 */
export function collectLongStringsOfRows(): void {
  let handed = 0;
  const count = (value: unknown) => {
    if (typeof value === "string" && value.length >= LONG_STRING) handed += value.length;
  };
  let restore = () => {};
  beforeAll(() => {
    const db = freshDatabase();
    restore = watchStatements(db.prepare("SELECT 1"), ({ args, rows }) => {
      for (const value of [...args, ...rows])
        if (value && typeof value === "object") Object.values(value).forEach(count);
        else count(value);
      if (handed < COLLECT_EVERY) return;
      handed = 0;
      collect();
    });
    db.close();
  });
  afterAll(() => restore());
}
