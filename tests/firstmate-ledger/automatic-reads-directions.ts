import type { LedgerEntry } from "../helpers/firstmateLedger";

export default [
  // INF-14679: Automatic reads the directions with the local time, so a pin would stop it following them.
  {
    rule: "a direction about where or when work runs keeps runs_on automatic",
    home: { tool: "update_task", parameter: "runs_on" },
    says: "Name a computer only when the captain names one for this task or crew reports a need; a direction about where or when work runs keeps automatic, which follows it unless the directions served say it reads no hours now.",
  },
] satisfies LedgerEntry[];
