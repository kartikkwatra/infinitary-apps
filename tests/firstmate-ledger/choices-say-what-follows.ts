import type { LedgerEntry } from "../helpers/firstmateLedger";

export default [
  // The trims that paid for a button's own line on what follows its press
  // (src/core/prompts/contract-revisions/choices-say-what-follows.md).
  {
    rule: "exactly one action is the default",
    home: { tool: "emit_card" },
    says: "marks exactly one default, the step you would take",
  },
  {
    rule: "an open action's targets, settings and subscriptions among them",
    home: { tool: "emit_card", parameter: "actions" },
    says: "kind open with target settings|subscriptions|projects",
  },
] satisfies LedgerEntry[];
