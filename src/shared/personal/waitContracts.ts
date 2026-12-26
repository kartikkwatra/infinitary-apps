/** A standing wait fact, shared with the task read; never a scheduling instruction. */
export type PanelTaskWait = {
  id: string;
  kind: "dependency" | "checks" | "run" | "job" | "allowance" | "start" | "decision" | "backlog";
  label: string;
  taskKeys?: string[];
  since?: number;
  next?: { kind: "next-read" | "check-back" | "reset" | "start"; at: number };
};

/** A heavy run waiting in a computer's line: what it asks and, when read, what is free there. */
export type PanelTaskLineWait = {
  computer: string;
  since: number;
  askedBytes: number;
  freeBytes?: number;
};
