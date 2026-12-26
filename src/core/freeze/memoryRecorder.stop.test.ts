import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MemoryRecorder, readMemoryRecord } from "./memoryRecorder";

const io: { beforeAppend?: () => Promise<void> } = {};
vi.mock("node:fs/promises", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return {
    ...actual,
    // Holds a real append at its I/O boundary; the write and the record stay real.
    appendFile: async (...args: Parameters<typeof actual.appendFile>) => {
      await io.beforeAppend?.();
      return actual.appendFile(...args);
    },
  };
});

// INF-16197: a merge batch's Linux run failed the alpha boot test's removal
// of the app's folder with ENOTEMPTY after the core's dispose resolved;
// nothing the recorder started may write there once its stop resolves.
describe("stopping the freeze recorder's memory reading", () => {
  it("resolves its stop only once the reading being written is in the record", async () => {
    const recordPath = join(scratchDir("infinitary-memory-stop-writing-"), "memory.jsonl");
    let appending: () => void = () => {};
    const appendBegan = new Promise<void>((resolve) => {
      appending = resolve;
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    io.beforeAppend = () => {
      appending();
      return held;
    };
    try {
      const recorder = new MemoryRecorder({ recordPath });
      recorder.start();
      await appendBegan;
      let stopped = false;
      const stop = recorder.stop().then(() => {
        stopped = true;
      });
      // Every promise already settled has run by the next turn, a stop that did not wait among them.
      await new Promise((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);
      release();
      await stop;
      expect(readMemoryRecord(recordPath)).toHaveLength(1);
    } finally {
      io.beforeAppend = undefined;
    }
  });
});
