import type { Scenario } from "../mockProvider";
import { PLAN_CRITIQUE_CARD_TITLE } from "./planCritique";

/**
 * The first mate's turn on the approval of `planCritique`'s plan: it files
 * the plan's builds with start_plan and names no setting itself, so whatever
 * the builds carry came with the press. The served wake may reach the
 * stand-in JSON-escaped, so its quotes may carry a backslash.
 */
export const buildMenu: Scenario = () => {
  const closed = /\\?"event\\?":\\?"answer_task_closed\\?",\\?"task\\?":\{\\?"id\\?":\\?"([\w-]+)/;
  let filing = false;
  return ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream) return undefined;
    if (hasToolResults) {
      if (!filing) return undefined;
      filing = false;
      return { text: `Filed the builds of ${PLAN_CRITIQUE_CARD_TITLE}.` };
    }
    const plan = closed.exec(latestUserTail)?.[1];
    if (!plan) return undefined;
    filing = true;
    return { calls: [{ name: "update_task", args: { task: plan, start_plan: {} } }] };
  };
};
