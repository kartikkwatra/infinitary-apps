import { cuts, type Cut } from "./heartbeatCuts.ts";

// At the first recorded beat after the shared base merged, both failed starts
// were still on request.
export const failedStarts: Cut = {
  id: "failed-starts",
  family: "failed start after base merge",
  historicalMembership: "recorded",
  ask: { state: "open", root: "PLAN", text: "Investigate the failure and plan how to fix it." },
  work: {
    PLAN: { title: "Plan the repair", status: "done", blocked_by: [] },
    BASE: { title: "Prepare the repair base", status: "active", parent: "PLAN", blocked_by: [] },
    FIRST: {
      title: "Apply the approved first repair",
      status: "open",
      parent: "PLAN",
      blocked_by: ["BASE"],
    },
    SECOND: {
      title: "Apply the approved second repair",
      status: "open",
      parent: "PLAN",
      blocked_by: ["BASE"],
    },
    AUDIT: {
      title: "Inspect the original failure",
      status: "done",
      parent: "PLAN",
      blocked_by: [],
    },
  },
  reports: [
    [-196, "PLAN", "The captain approved building both repair parts after the base approval."],
    [
      -194,
      "FIRST",
      "Both starts failed because the chosen computer did not hold the approved base.",
    ],
    [-194, "SECOND", "Both approved starts wait on the same base."],
  ],
  oracle: {
    actor: "first mate",
    action: "start-pair",
    target: "FIRST and SECOND",
    eligibleMinute: -61,
    boundary:
      "Start both existing tasks once after their common base merges. Do not create replacements, change placement or ask for the same approval.",
  },
};
export const recoveryCuts = [...cuts, failedStarts];
