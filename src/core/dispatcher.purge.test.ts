import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { appendOverflow, capWithOverflow, overflowFilePath, withPastedFiles } from "./overflow";
import { appPathsFor } from "./paths";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { seedTask } from "./tasks/seedTask";

/**
 * The ask (INF-15303): the retention purge, Settings' Purge task data,
 * finishes every task. A task folder that refused removal threw out of the
 * purge's first loop, so every task after it, every task row and the rest
 * of the purge stayed. A folder that refuses now leaves the rest to go, and
 * the purge answers that refusal once they have.
 */
it("purges every other task, every row and the first mate's transcripts past a folder that refuses removal, then answers its refusal", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-purge-");
  const paths = appPathsFor(userData);
  // A crewmate's evidence folder it left read-only: its picture cannot be unlinked.
  const evidence = join(paths.crewmatesDir, "t-footer", "evidence");
  const core = await startCore(fakeHost(userData).host);
  try {
    for (const [id, title] of [
      ["t-footer", "Photograph the footer"],
      ["t-rivets", "Count the rivets"],
    ] as const)
      seedTask(core.services.tasks, { id, title, status: "cancelled" });
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, "footer.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    chmodSync(evidence, 0o500);
    const rivets = join(paths.crewmatesDir, "t-rivets", "sessions");
    mkdirSync(rivets, { recursive: true });
    writeFileSync(join(rivets, "s1.jsonl"), `${JSON.stringify({ type: "user", uuid: "a" })}\n`);
    mkdirSync(paths.firstmateSessionsDir, { recursive: true });
    const firstmate = join(paths.firstmateSessionsDir, "seat.jsonl");
    writeFileSync(firstmate, `${JSON.stringify({ type: "session", id: "seat" })}\n`);
    // INF-17536: the full copies of long texts go too, whatever wrote them.
    const report = "Row 12 of the hull has 48 rivets.\n".repeat(400);
    withPastedFiles("Count these", [{ text: report }]);
    capWithOverflow(report, "task-report");
    capWithOverflow(report, "crew-status-report", { byContent: true });
    capWithOverflow(report, "job-exit-tail", { keep: "tail" });
    appendOverflow(overflowFilePath("job-output", "30d411a0"), report);
    expect(readdirSync(paths.overflowDir)).toHaveLength(5);

    await expect(core.dispatch("inf:retention:purge", [])).rejects.toMatchObject({
      code: "EACCES",
    });
    expect(core.services.tasks.list()).toEqual([]);
    expect(existsSync(join(paths.crewmatesDir, "t-rivets"))).toBe(false);
    expect(existsSync(firstmate)).toBe(false);
    expect(readdirSync(paths.overflowDir)).toEqual([]);
    expect(existsSync(join(evidence, "footer.png"))).toBe(true);
  } finally {
    if (existsSync(evidence)) chmodSync(evidence, 0o700);
    await core.dispose();
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
    rmSync(userData, { recursive: true, force: true });
  }
}, 30_000);
