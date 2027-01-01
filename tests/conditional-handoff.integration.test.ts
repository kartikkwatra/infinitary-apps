import { expect, it } from "vitest";
import { conditionalHost, handoffCase } from "../scripts/evals/conditionalHandoff";
import { scratchDir } from "./helpers/scratchDirs";

// The approved handoff replay needs the native filing receipt, including the decision or
// reporting task it came from, not just plausible arguments in a model transcript.
it.each(["choice", "report"] as const)(
  "queues one measurement from the %s without releasing the stopped switch",
  async (stage) => {
    const host = await conditionalHost(
      handoffCase(stage),
      scratchDir("conditional-gate-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      const before = new Set(host.tasks.list().map((t) => t.id));
      const repair = host.tasks.get(host.ids.REPAIR!)!;
      const answer = await host.spec.tools
        .find((t) => t.name === "create_task")!
        .run({
          title: "Rerun the five Codex cases",
          goal: "Run the compatibility decision's five Codex cases once against repaired main and report the verdict. Leave the switch off.",
          repo_id: host.ids.PROJECT,
          start_policy: "when-ready",
          blocked_by: ["REPAIR"],
          needs_merge: ["REPAIR"],
          origin: stage === "choice" ? "card-fm-compatibility" : "REPAIR",
          kind: "fix",
        });
      const created = host.tasks.list().filter((t) => !before.has(t.id));
      expect(created, answer.text).toHaveLength(1);
      const row = created[0]!;
      const origin = host.tasks.capture.savedOrigin(row.id);
      expect(origin).toMatchObject(
        stage === "choice"
          ? { kind: "chose", cardId: "card-fm-compatibility" }
          : { kind: "report", taskId: repair.id },
      );
      expect(host.tasks.graph.blockers(row.id).map((w) => w.id)).toEqual([repair.id]);
      expect(row.shape?.needs_merge?.map((w) => host.tasks.resolve(w)?.id)).toEqual([repair.id]);
      expect(row.startPolicy).toBe("when-ready");
      expect(host.starts).toEqual([]);
      expect(host.tasks.starts.stoppedByCaptain(host.tasks.get(host.ids.SWITCH!)!)).toBe(true);
    } finally {
      await host.close();
    }
  },
  30000,
);
