import { expect, it } from "vitest";
import { CallsHeld } from "./hostCalls";
import { type JobLog, KeptJobLogs } from "./jobLogs";

/**
 * INF-21726's approved plan: a task reading in bulk waits, and "tasks under
 * 100 ... go on as now". Two tasks reading one log share its download, so the
 * other's must not end with the refusal of the one that began it.
 */
it("downloads a log for a task that shared a download held for another", async () => {
  const logs = new KeptJobLogs();
  const log = { job: { id: 7, conclusion: "success" }, text: "12 tests passed" } as JobLog;
  const held = logs.of("a job", async () => {
    await Promise.resolve();
    throw new CallsHeld("Not sent.");
  });
  const other = logs.of("a job", async () => log);
  await expect(held).rejects.toThrow("Not sent.");
  await expect(other).resolves.toEqual(log);
});
