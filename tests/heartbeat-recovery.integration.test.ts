import { expect, it } from "vitest";
import { CUT_CLOCK } from "../scripts/evals/heartbeatHandoffs";
import { evaluation } from "../scripts/evals/heartbeatRecovery";
import { heartbeatInventory } from "../src/core/orchestrator/heartbeatHandoffs";
import { IDLE_ROW_MS } from "../src/core/orchestrator/standingWork";
import { scratchDir } from "./helpers/scratchDirs";

async function fixture(id: string) {
  return evaluation.host(
    evaluation.cases.find((c) => c.id === `product-${id}`)!,
    scratchDir("handoff-recovery-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
}

it("groups the failed pair under its working ask and revisits it after two hours", async () => {
  const host = await fixture("failed-starts");
  try {
    const a = host.tasks.get(host.ids.FIRST!)!,
      b = host.tasks.get(host.ids.SECOND!)!;
    const thread = host.supervisor.askEnding.thread("request")!;
    expect(host.supervisor.askEnding.listedWork(thread)).toHaveLength(5);
    expect(host.supervisor.askEnding.state(thread).kind).toBe("working");
    expect(host.prompt).toContain(a.key);
    expect(host.prompt).toContain(b.key);
    expect(host.prompt).toContain("request");
    expect(host.prompt).toContain("rows[1]");
    const read = (at: number) =>
      heartbeatInventory(
        { ...host, ending: host.supervisor.askEnding, waits: host.supervisor.waits },
        at,
      );
    expect(read(CUT_CLOCK + IDLE_ROW_MS - 1).due).toBe(false);
    expect(read(CUT_CLOCK + IDLE_ROW_MS).due).toBe(true);
    for (const task of [a, b])
      host.supervisor.cards.put({
        id: `placement-${task.id}`,
        taskId: task.id,
        author: "crewmate",
        status: "ready",
        priority: 0,
        title: "Repair placement",
        body: "<p>Choose where to run the approved repair.</p>",
        meta: "",
        actions: [
          { id: "wait", label: "Wait for the approved base", default: true },
          { id: "change", label: "Choose another computer" },
        ],
        createdAt: CUT_CLOCK,
      });
    expect(read(CUT_CLOCK + IDLE_ROW_MS).due).toBe(false);
    for (const card of host.supervisor.cards
      .snapshot()
      .filter((c) => c.id.startsWith("placement-")))
      host.supervisor.cards.resolve(card, "change", "change");
    expect(read(CUT_CLOCK + IDLE_ROW_MS).due).toBe(true);
    host.tasks.capture.markAnswered("request", null);
    expect(read(CUT_CLOCK + IDLE_ROW_MS).text()).not.toContain("open_asks[1]: request");
  } finally {
    await host.close();
  }
}, 30000);

it("lists only the automation review beyond twelve outside waits", async () => {
  const host = await fixture("review-beyond-page");
  try {
    expect(host.prompt).toContain(host.tasks.get(host.ids.BUILD!)!.key);
    expect(host.prompt.match(/\bCOMP-\d+\b/g)).toEqual([
      host.tasks.get(host.ids.BUILD!)!.key,
      host.tasks.get(host.ids.BUILD!)!.key,
    ]);
    const task = host.tasks.get(host.ids.DEP1!)!;
    host.tasks.turns.recordReport(task.id, {
      text: "Waiting for the first mate to request the review.",
      declared: {
        workWait: {
          owner: "first mate",
          end: "review starts",
          observation: "No reviewer has started.",
          cheapestWay: "Start the review.",
          outside: false,
        },
      },
    });
    const audit = heartbeatInventory(
      { ...host, ending: host.supervisor.askEnding, waits: host.supervisor.waits },
      CUT_CLOCK,
    );
    expect(audit.text()).toContain(task.key);
  } finally {
    await host.close();
  }
}, 30000);
