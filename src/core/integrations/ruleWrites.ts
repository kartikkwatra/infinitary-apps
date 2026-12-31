import { randomUUID } from "node:crypto";
import { actionSignature } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationSettingsStore } from "./store";

/**
 * Set the rule of some of one connection's actions, writing the approvals
 * and the rule marks once however many actions change: a group line sets
 * every action of a server that may list hundreds, and writing both files
 * per action held the app's main thread.
 */
export function writeRules(
  store: IntegrationSettingsStore,
  ref: string,
  specs: readonly IntegrationActionSpec[],
  allowed: boolean,
): void {
  if (specs.length === 0) return;
  const all = store.approvals();
  const actions = all[ref] ?? {};
  for (const spec of specs)
    if (allowed) actions[spec.name] = actionSignature(spec);
    else delete actions[spec.name];
  if (Object.keys(actions).length) all[ref] = actions;
  else delete all[ref];
  store.writeApprovals(all);
  // Any change of the rule or the switch ends Allow for the rest of this task (INF-2993).
  const marks = store.ruleMarks();
  marks[ref] = { ...(marks[ref] ?? {}) };
  for (const spec of specs) marks[ref][spec.name] = randomUUID();
  store.writeRuleMarks(marks);
}
