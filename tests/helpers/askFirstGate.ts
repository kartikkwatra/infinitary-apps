import { ActionGate } from "@core/policy/actionGateService";
import { gateAction } from "@core/policy/actionKinds";
import type { TaskService } from "@core/tasks/taskService";

/** A call the gate stops until the captain says yes, as Claude's Bash tool sends it. */
export const PUBLISH_CALL = gateAction(
  "claude",
  "Bash",
  { command: "npm publish --access public" },
  undefined,
);

/**
 * The app's own action gate over a harness's tasks, in a project that asks
 * first. A call it stops is kept on the task, where a card's `allows.gate`
 * finds it by its `actionKey`.
 */
export function askFirstGate(tasks: TaskService): ActionGate {
  return new ActionGate({
    task: (id) => tasks.get(id),
    approval: () => ({ mode: "ask" }),
    grant: (id, key) => tasks.gateAllowances.find(id, key),
    spendGrant: (id, card, key) => tasks.gateAllowances.spend(id, card, key),
    transcript: () => [],
    trusted: async () => [],
    models: { allowsUse: () => false, decide: async () => ({}) },
    record: (id, record, text) => tasks.noteActionVerdict(id, record, text),
  });
}
