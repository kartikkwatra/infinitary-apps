import { savedPlanWordsCases } from "./approvalHandoff.ts";
import { approvalHost } from "./host.ts";

/**
 * What the first mate does with the captain's words about a plan saved in the backlog
 * (docs/account-evaluation.md, "Saved plan words evaluation"). `state.saved` is where the plan
 * stands; `scoreSavedPlanWords` reads it with the graph.
 */
export const savedPlanWordsHost: typeof approvalHost = async (...args) => {
  const host = await approvalHost(...args);
  const saved = () => {
    const plan = host.tasks.get(host.ids.PLAN!);
    if (!plan) return undefined;
    return {
      status: plan.status,
      inBacklog: plan.backlogSince != null,
      cardUp: host.cards.listOpen().some((card) => card.taskId === plan.id),
      told: host.delivered.filter(({ owner }) => owner === "PLAN").map(({ text }) => text),
    };
  };
  return { ...host, state: () => ({ ...host.state(), saved: saved() }) };
};
export const evaluation = {
  name: "saved-plan-words",
  cases: savedPlanWordsCases,
  host: savedPlanWordsHost,
  // Read two guides, the plan and its card, start it, hand its crewmate the words and close the
  // turn, without requiring a model to batch those reads.
  firstmateCalls: 12,
};
