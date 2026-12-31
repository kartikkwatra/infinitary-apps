import type { AllowWhy } from "@shared/allowMenu";
import type { Evaluation } from "./authority";
import type { Coverage } from "./coverage";
import type { YesProject } from "./projectUses";
import type { RecipientFacts } from "./recipient";
import type { UseComputer } from "./requests";
import type { PreparedSecret } from "./vault";

/** What a trusted approval screen shows: checked facts, and the requester's words beside them. */
export type UseDescription = {
  request: string;
  /** The operation key a saved Allow names (`recipient.ts`); decisions saved before Always allowed name this run by it. */
  operation: string;
  /** Every key a saved decision may name for this run (`PreparedRecipient.operations`). */
  operations: string[];
  facts: RecipientFacts;
  /** The computer the program runs on, when it is not this one. */
  computer?: UseComputer;
  secrets: PreparedSecret[];
  reason: string;
  evaluation: Evaluation;
  /**
   * The task Allow for this task would cover, when the card may offer it
   * (docs/secrets.md, "Allow for this task"): a task asked, the program runs
   * on this computer or on a computer that runs a covered run in place, and
   * no saved Ask covers the run.
   */
  forTask?: string;
  /**
   * The project For this project would cover, where `forTask` is offered and
   * the task was in one when the use was asked. A card offers it only while
   * `offersProject` still answers it.
   */
  forProject?: YesProject;
  /** The task whose use waits on a card, and why it does. */
  asks?: { task: string; why: AllowWhy };
  /** The widest yes a use that needed no card ran under, where no saved decision allowed it. */
  covered?: Coverage["by"];
  /** Program and interpreter paths that run in place although the person could change them (`PreparedRecipient.checkedAgain`). */
  checkedAgain?: string[];
};
