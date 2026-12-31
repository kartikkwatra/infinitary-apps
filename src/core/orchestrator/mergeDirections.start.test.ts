import { expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeClockEachTest, setup, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { DecisionStore } from "../storage/decisionStore";

fakeClockEachTest();

// The approved merge-offer rule moves direction-based autonomy off both Start tools, but leaves the person's instructions for a specific task in force.
it("rejects a direction on update and spawn before either one changes the task board", async () => {
  const db = freshDatabase();
  let on = true;
  const decide = vi.fn(async () => ({}));
  const words = "Ask me before merging the meter fix or the settings fix.";
  const h = setup({
    db,
    seedTasks: [{ id: "meter-fix", title: "Fix the meter", status: "queued" }],
    mergeDecision: {
      models: { allowsUse: () => on, switchMark: () => 0, decide },
      ledger: new DecisionStore(db),
      words: () => words,
      directions: () => [],
    },
  });
  await h.agent.converse(words);
  const tools = toolsOf(h.specs);
  const run = async (name: string, params: Record<string, unknown>) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Missing tool ${name}`);
    try {
      return (await tool.execute(name, params)).content[0]?.text ?? "";
    } catch (e) {
      return String(e);
    }
  };
  const meter = () => h.tasks.policiesOf(h.tasks.get("meter-fix"))?.autonomy;
  const before = meter();
  const update = { task: "meter-fix", autonomy: "off" };
  const spawn = {
    title: "Fix settings",
    goal: "Keep the settings choice on restart.",
    user_words: words,
    shape: { kind: "fix", autonomy_ask: false },
  };
  const from = { direction: "d:d-meter" };
  expect(await run("update_task", { ...update, ...from })).toContain("merge offer");
  expect(meter()).toEqual(before);
  expect(await run("spawn_crewmate", { ...spawn, ...from })).toContain("merge offer");
  expect(h.tasks.list().map((t) => t.title)).not.toContain(spawn.title);
  await run("update_task", update);
  expect(meter()).toEqual({ value: false, source: "task" });
  await run("spawn_crewmate", spawn);
  expect(h.tasks.policiesOf(h.tasks.list().find((t) => t.title === spawn.title))?.autonomy).toEqual(
    { value: false, source: "task" },
  );
  on = false;
  await run("update_task", { ...update, ...from, autonomy: "on" });
  expect(meter()).toEqual({ value: true, source: "task" });
  expect(decide).not.toHaveBeenCalled();
});
