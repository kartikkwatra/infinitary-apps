/**
 * The idle form of the detach order on a computer that runs work
 * (`idle-let-go.md`; the approved plan of INF-7775, part A): the home asks a
 * waiting crewmate's Claude client to go, and the computer decides from its
 * live session, so background work the client still runs there is never cut.
 *
 * And the let-go of a move to another account (`moved-client-jobs.md`, outside
 * request #3600): the home hears that the move ended each command, with where
 * its output is, and the task's waiting heavy runs keep their places.
 */
import type { PlacedSpec } from "@shared/work";
import { describe, expect, it, vi } from "vitest";
import { scriptedClaudeWorld } from "../../../tests/helpers/scriptedClaudeContract";
import { placed, sessionHostHooks, TASK } from "../../../tests/helpers/sessionHostWorld";
import { PlacedTasks } from "./placedTasks";

sessionHostHooks();

describe("the idle detach order", () => {
  it("keeps a client that runs background work, and lets it go once that work is over", async () => {
    const claude = await scriptedClaudeWorld();
    const at = await placed({ claude });
    const spec: PlacedSpec = { ...at.spec, binding: { backend: "claude" }, model: claude.model };
    const tasks = new PlacedTasks(at.dataDir);
    const idleDetach = (round: number) =>
      at.order("inf:session:detach", [{ orderId: `detach:${round}`, task: TASK, idle: true }]);
    try {
      claude.answer({ text: "The suite runs in the background." });
      await at.order("inf:session:open", [{ orderId: "open:1", task: TASK, spec }]);
      await at.order("inf:session:prompt", [
        { orderId: "prompt:1", task: TASK, text: "Run the suite in the background." },
      ]);
      await at.ended(1);
      claude.listBackgroundTasks([{ id: "bybac1mss", description: "Run the long suite" }]);
      await expect.poll(() => tasks.jobs(TASK).length).toBe(1);

      expect(await idleDetach(1)).toEqual({ ok: true, letGo: false });
      expect(claude.released()).toBe(false);
      expect(tasks.jobs(TASK).map((job) => job.exit)).toEqual([undefined]);

      claude.listBackgroundTasks([]);
      await expect.poll(() => tasks.jobs(TASK).every((job) => job.exit !== undefined)).toBe(true);
      expect(await idleDetach(2)).toEqual({ ok: true, letGo: true });
      expect(claude.released()).toBe(true);
    } finally {
      if (!claude.released()) claude.endClient();
    }
  });

  it("tells the home that the move ended a command, with where its output is", async () => {
    const claude = await scriptedClaudeWorld();
    const accountMoved = vi.fn();
    const at = await placed({
      claude,
      accountMoved,
      homeChanges: ["job-real-ends", "moved-client-jobs"],
    });
    const spec: PlacedSpec = { ...at.spec, binding: { backend: "claude" }, model: claude.model };
    try {
      claude.answer({ text: "The suite runs in the background." });
      await at.order("inf:session:open", [{ orderId: "open:1", task: TASK, spec }]);
      await at.order("inf:session:prompt", [
        { orderId: "prompt:1", task: TASK, text: "Run the suite in the background." },
      ]);
      await at.ended(1);
      claude.listBackgroundTasks([{ id: "bybac1mss", description: "Run the long suite" }]);
      await expect.poll(() => new PlacedTasks(at.dataDir).jobs(TASK).length).toBe(1);
      claude.answerStops(["bybac1mss"]);

      await at.order("inf:session:detach", [{ orderId: "detach:1", task: TASK, moved: true }]);

      await expect
        .poll(() =>
          at.home.effects
            .filter(({ channel }) => channel === "inf:work:job-exit")
            .map(({ request }) => request.exit),
        )
        .toMatchObject([
          {
            jobId: "bybac1mss",
            command: "Run the long suite",
            interrupted: "client",
            moved: true,
            output: { path: "/private/tmp/claude-501/tasks/bybac1mss.output" },
          },
        ]);
      expect(accountMoved).toHaveBeenCalledExactlyOnceWith(TASK);
    } finally {
      if (!claude.released()) claude.endClient();
    }
  });

  it("keeps a client whose conversation carries on by itself", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const claude = await scriptedClaudeWorld({ beforeToolRecord: () => held });
    const at = await placed({ claude });
    const spec: PlacedSpec = { ...at.spec, binding: { backend: "claude" }, model: claude.model };
    try {
      claude.answer({ text: "The suite runs in the background." });
      await at.order("inf:session:open", [{ orderId: "open:1", task: TASK, spec }]);
      await at.order("inf:session:prompt", [
        { orderId: "prompt:1", task: TASK, text: "Run the suite in the background." },
      ]);
      await at.ended(1);
      claude.answer({ tool: "note_progress", answer: "The suite passed." });
      claude.continueTurn();
      await expect
        .poll(() => at.home.events.some(({ event }) => event.type === "tool_start"))
        .toBe(true);

      expect(
        await at.order("inf:session:detach", [{ orderId: "detach:1", task: TASK, idle: true }]),
      ).toEqual({ ok: true, letGo: false });
      expect(claude.released()).toBe(false);
    } finally {
      release();
      if (!claude.released()) claude.endClient();
    }
  });
});
