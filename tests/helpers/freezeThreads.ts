import { Worker } from "node:worker_threads";
import { vi } from "vitest";

/**
 * The freeze recorder's threads a test starts, and which of them still run:
 * the watchdog, known by the record it is handed, and the tally's, by its
 * first run. It finds each by the first message the main thread posts it, so
 * it misses a thread that is never posted to; `vi.restoreAllMocks` ends it.
 */
export function watchFreezeThreads(): { seen: () => string[]; running: () => string[] } {
  const threads = new Map<Worker, { name: string; ended: boolean }>();
  const post = Worker.prototype.postMessage;
  vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
    this: Worker,
    value: unknown,
    transferList?: Parameters<Worker["postMessage"]>[1],
  ) {
    if (!threads.has(this) && value && typeof value === "object") {
      const name = "record" in value ? "watchdog" : "startRun" in value ? "tally" : undefined;
      if (name) {
        const thread = { name, ended: false };
        threads.set(this, thread);
        this.once("exit", () => {
          thread.ended = true;
        });
      }
    }
    post.call(this, value, transferList);
  });
  return {
    seen: () => [...threads.values()].map((thread) => thread.name),
    running: () =>
      [...threads.values()].filter((thread) => !thread.ended).map((thread) => thread.name),
  };
}
