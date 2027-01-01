import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/**
 * A crewmate that passes a spending limit between its two steps
 * (`cost-limit.spec.ts`): a brief carrying this marker runs one read-only
 * command, then reports, each a response of its own, so a limit its first
 * response passes stops it before the report.
 */
export const COST_LIMIT_MARKER = "count the meter readings twice";
export const COST_LIMIT_REPORT = "Both counts of the meter readings agree.";

export const costLimitCrew: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(COST_LIMIT_MARKER)) return undefined;
    if (calledTool(body, "report")) return { text: "Done." };
    if (calledTool(body, "bash"))
      return { calls: [{ name: "report", args: { text: COST_LIMIT_REPORT } }] };
    return { calls: [{ name: "bash", args: { command: "node --version" } }] };
  };
