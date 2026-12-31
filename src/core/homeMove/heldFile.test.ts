import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { heldFile } from "./heldFile";

/**
 * Outside issue #2774: a stuck undo names the file another program has open
 * (docs/devices.md, "The app while a move is placed"). Windows refuses the
 * file and every folder it is in, which the stand-in below answers;
 * undoHeld.windows.integration.test.ts asks Windows itself.
 */

/** A folder of two tasks' files, and a system that refuses `held` and each folder it is in. */
function record(held: string) {
  const root = scratchDir("infinitary-held-file-");
  for (const path of ["t1/evidence/after.png", "t1/state.json", "t2/evidence/review.txt"]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "");
  }
  const tried: string[] = [];
  const refuses = async (path: string) => {
    tried.push(path);
    return join(root, held).startsWith(path);
  };
  return { root, tried, refuses };
}

describe("the file a stuck undo names", () => {
  it("is the one held, however deep, not the folder that could not be moved", async () => {
    const { root, refuses } = record("t2/evidence/review.txt");
    expect(await heldFile(root, undefined, { refuses })).toBe(join(root, "t2/evidence/review.txt"));
  });

  it("is the last one again while it is still held, with no look through the record", async () => {
    const { root, tried, refuses } = record("t2/evidence/review.txt");
    const last = join(root, "t2/evidence/review.txt");
    expect(await heldFile(root, last, { refuses })).toBe(last);
    expect(tried).toEqual([last]);
  });

  it("is the folder once the look runs out of time, so an undo of a large record still answers", async () => {
    const { root, refuses } = record("t2/evidence/review.txt");
    expect(await heldFile(root, undefined, { refuses, lookMs: -1 })).toBe(root);
  });
});
