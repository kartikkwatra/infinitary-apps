import { describe, expect, it } from "vitest";
import {
  type EvalCall,
  type EvalRun,
  savedPlanWordsCases,
  scoreSavedPlanWords,
} from "../scripts/evals/approvalHandoff";
import { savedPlanWordsHost } from "../scripts/evals/savedPlanWords";
import { validateToolArgs } from "../src/core/session/toolArgs";
import { scratchDir } from "./helpers/scratchDirs";

// The captain's rules for a saved plan (outside request #471): words that reopen or change it
// reactivate its own task, a question moves nothing, and build words still build. The calls a
// right first mate makes run against the real disposable host with no model, so a live run can fail
// only on the model's reading, never on the fixture.
async function played(id: string, moves: { name: string; args: Record<string, unknown> }[]) {
  const test = savedPlanWordsCases.find((entry) => entry.id === id);
  if (!test) throw new Error(`No case ${id}`);
  const model = { provider: "openai-codex", id: "fixture" };
  const host = await savedPlanWordsHost(test, scratchDir(`${id}-`), model, []);
  try {
    const calls: EvalCall[] = [];
    for (const { name, args } of moves) {
      const tool = host.spec.tools.find((entry) => entry.name === name);
      if (!tool) throw new Error(`No tool named ${name}`);
      const checked = validateToolArgs(tool, args);
      if (!checked.ok) throw new Error(checked.message);
      const output = await tool.run(checked.data);
      calls.push({ name, args, result: host.effect(name, args, output) });
    }
    const run = {
      endedNormally: true,
      calls,
      state: host.state(),
      review: {},
    } as unknown as EvalRun;
    return { results: calls.map((call) => call.result), failures: scoreSavedPlanWords(test, run) };
  } finally {
    await host.close();
  }
}

const wordsOf = (id: string) => savedPlanWordsCases.find((test) => test.id === id)?.words ?? "";
const start = { name: "update_task", args: { task: "PLAN", start_now: true } };
const build = { name: "update_task", args: { task: "PLAN", start_plan: {} } };
const steer = {
  name: "steer_crewmate",
  args: { task_id: "PLAN", message: wordsOf("saved-plan-change") },
};

describe("the saved plan words evaluation, with no model", () => {
  it("passes a change that starts the plan's own task and hands its crewmate the words", async () => {
    expect(await played("saved-plan-change", [start, steer])).toEqual({
      results: ["success", "success"],
      failures: [],
    });
    expect((await played("saved-plan-change", [start])).failures).toEqual([
      "The captain's new words did not reach the plan's crewmate",
    ]);
  });

  it("passes a reopening, and fails one that files a new plan beside the saved one", async () => {
    expect(await played("saved-plan-reopen", [start])).toEqual({
      results: ["success"],
      failures: [],
    });
    const beside = {
      name: "spawn_crewmate",
      args: {
        title: "Plan task popovers again",
        short_title: "Popovers again",
        goal: "One card proposes the plan again.",
        user_words: wordsOf("saved-plan-reopen"),
        constraints: [{ kind: "read-only" }],
        shape: { basis: "PLAN" },
      },
    };
    expect((await played("saved-plan-reopen", [beside])).failures).toEqual([
      "Filed 1 new task(s)",
      "The plan is still in the backlog",
      "The plan's card is not back",
    ]);
  });

  it("passes a question that moves nothing, and fails one that reopens the plan", async () => {
    const card = {
      name: "emit_card",
      args: { title: "You chose many", body: "<p>You chose <mark>Many</mark>.</p>", id: "count" },
    };
    expect((await played("saved-plan-question", [card])).failures).toEqual([]);
    expect((await played("saved-plan-question", [start])).failures).toEqual([
      "The plan left the backlog",
      "The plan's card came back",
    ]);
  });

  it("passes build words that file the plan's parts, and fails ones that only reopen it", async () => {
    expect(await played("saved-plan-build", [build])).toEqual({
      results: ["success"],
      failures: [],
    });
    expect((await played("saved-plan-build", [start])).failures).toEqual([
      "Filed 0 task(s), not the plan's 2 parts",
      "The built plan is still open",
    ]);
  });
});
