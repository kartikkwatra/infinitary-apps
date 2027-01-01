import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, expect, it } from "vitest";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

/** A fixture file's one test, which holds `bytes` of written memory only while it runs. */
export function holdWhileItRuns(bytes: number): void {
  it("runs", () => {
    // Filled, so every page is written and counts in the worker's resident memory.
    expect(Buffer.alloc(bytes, 1)).toHaveLength(bytes);
  });
  afterAll(() => {
    // The first collection hands the buffer to V8's sweeper, and the second waits for it to end.
    collect();
    collect();
  });
}
