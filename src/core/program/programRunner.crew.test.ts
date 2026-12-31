/**
 * A program as the crew runs it (docs/programs.md; `CrewPrograms`). These
 * cases pin the behaviour no other test reaches: its ask() answered through
 * the one-question session, a part the host refuses to file, and a drop
 * while a part is underway. Each runs the script in the real program
 * process and reads the record, the first mate's wake and the answer.
 */

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_COST_LIMIT } from "@shared/costLimit";
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  intentOf,
  type SetupExtras,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { costCardId } from "../orchestrator/costLimits";
import { forkChildProcess } from "../sql/forkChildProcess";
import { CostLimitStore } from "../storage/costLimitStore";
import { UsageStore } from "../storage/usageStore";
import { LEVELS_UNANSWERED } from "./programQuestions";

const PROGRAM_WAIT = { timeout: 20_000, interval: 25 };
const programProcess = forkChildProcess(
  fileURLToPath(new URL("../program/programProcess.ts", import.meta.url)),
);

async function running(
  script: string,
  extras: SetupExtras = {},
  crewmate: FakeCrewmate = fakeCrewmate(),
) {
  const h = setup(crewmate, { ...extras, programProcess });
  const dir = scratchDir("infinitary-program-");
  execFileSync("git", ["-C", dir, "init", "--initial-branch=main"]);
  const { repo } = await h.repos.setup({ kind: "adopt", path: dir, name: "meterlab" });
  const program = h.supervisor.intake.plan({
    title: "Cap the meter's rendered results",
    intent: intentOf("Cap what the meter renders."),
    repoId: repo.id,
    startPolicy: "when-ready",
    shape: { program: { script, bound: 2 } },
  });
  h.supervisor.intake.graphChanged();
  return { ...h, crewmate, program };
}

describe("a program the crew runs", () => {
  it("answers ask() through the one-question session, checked against its schema, and with null when the app has none", async () => {
    const FILE = {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    };
    const script = `return await ask("Which file renders the meter?", ${JSON.stringify(FILE)});`;
    const asked: { caller: { purpose: string; taskId?: string }; text: string }[] = [];
    const h = await running(script, {
      answerJson: async (caller, _instruction, text) => {
        asked.push({ caller, text });
        return { text: '{"file":"src/meter.ts"}' };
      },
    });
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({ file: "src/meter.ts" });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.caller).toEqual({ purpose: "program-ask", taskId: h.program.id });
    expect(asked[0]?.text).toContain("Which file renders the meter?");
    expect(h.tasks.graph.children(h.program.id)).toEqual([]);

    const none = await running(`const answer = await ask("Which file?", null); return { answer };`);
    await vi.waitFor(
      () => expect(none.tasks.get(none.program.id)?.status).toBe("done"),
      PROGRAM_WAIT,
    );
    expect(none.tasks.latestResult(none.program.id)?.value).toEqual({ answer: null });
  });

  // INF-20903, "work stops, and says why": a question unanswered for want of
  // a placed model says so on the program's timeline, and any other failure does not.
  it.each([
    [LEVELS_UNANSWERED, 1],
    ["timeout", 0],
  ])("says why ask() answered null after %s", async (failed, lines) => {
    const h = await running(`const answer = await ask("Which file?", null); return { answer };`, {
      answerJson: async () => ({ failed }),
    });
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({ answer: null });
    expect(
      h.tasks
        .timeline(h.program.id)
        .filter(({ text }) => text.startsWith("no model in your levels is available")),
    ).toHaveLength(lines);
  });

  it("throws a part the host will not file into the script's await, filing nothing", async () => {
    const h = await running(`
      try {
        await task("Find where the meter renders.", { schema: { type: "array" } });
        return { filed: true };
      } catch (caught) {
        return { refused: caught.message };
      }
    `);
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    // The refusal's words are owned by intake.git.test.ts; the script's await
    // only has to catch that schema refusal.
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({
      refused: expect.stringContaining("result_schema must have an object at its root"),
    });
    expect(h.tasks.graph.children(h.program.id)).toEqual([]);
  });

  it("stops at once on a drop while a part is underway, closing the part first and then the program", async () => {
    const h = await running(`return await task("Cap the meter.");`);
    const part = await vi.waitFor(() => {
      const found = h.tasks.graph.children(h.program.id)[0];
      if (found?.status !== "active" || !h.crewmate.promptCalls.length)
        throw new Error("the part has not started");
      return found;
    }, PROGRAM_WAIT);

    expect(h.supervisor.intake.dropTask(h.program.key, { reason: "changed course" })).toBe(
      `Dropping ${h.program.key} "Cap the meter's rendered results": its program stopped, and its started part ${part.key} close first, their work saved.`,
    );
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("dropped"), PROGRAM_WAIT);
    expect(h.tasks.get(part.id)).toMatchObject({ status: "dropped", closedReason: "superseded" });
    expect(h.tasks.get(h.program.id)?.closedReason).toBe("cancelled");
    // The script never finished: the first mate hears no program end.
    expect(h.ops.join("\n")).not.toContain(`the program on task ${h.program.key}`);
  });

  // INF-13256 piece 1 (#526, #553): the last part's cost lands at its turn end,
  // after its report, so the hold's card goes up as the program closes itself.
  it.each([
    ["finishes", `return await task("Cap the meter.");`, "done", "finished"],
    ["stops", `await task("Cap the meter."); throw new Error("no memo");`, "dropped", "failed"],
  ])(
    "takes its cost-limit card down when its script %s past the limit",
    async (_, script, status, reason) => {
      let usage: UsageStore | undefined;
      let store: CostLimitStore | undefined;
      const h = await running(
        script,
        {
          costLimits: (db) => {
            usage = new UsageStore(db);
            store = new CostLimitStore(db);
            return { store, appLimit: () => DEFAULT_COST_LIMIT };
          },
          recordUsage: (input) => usage?.record({ ...input, at: Date.now() }),
        },
        fakeCrewmate({ model: { provider: "anthropic", id: "claude-opus-5-5" } }),
      );
      const spec = await vi.waitFor(() => {
        const found = h.specs.find((each) => each.taskId !== h.program.id);
        if (!found || !h.crewmate.promptCalls.length) throw new Error("the part has not started");
        return found;
      }, PROGRAM_WAIT);
      await spec.onReport?.("Capped the meter at 200 rows.");
      h.crewmate.emit({
        type: "turn_end",
        taskId: spec.taskId,
        usage: { input: 90_000, output: 3_000, cost: 54 },
      } as Parameters<typeof h.crewmate.emit>[0]);
      h.crewmate.finishPrompt();

      await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe(status), PROGRAM_WAIT);
      expect(h.tasks.get(h.program.id)?.closedReason).toBe(reason);
      // The hold was placed on the program, so its card went up before the close.
      expect(store?.hold(h.program.id)).toMatchObject({ limitUsd: 50, spentUsd: 54 });
      expect(h.cardStore.get(costCardId(h.program.id))).toBeDefined();
      expect(h.supervisor.cards.shown(costCardId(h.program.id))).toBeUndefined();
      expect(h.cardStore.listOpen().map((card) => card.id)).not.toContain(costCardId(h.program.id));
      await h.supervisor.disposeAll();
    },
    60_000,
  );
});
