import type { CrewSupervisorOptions } from "../../src/core/orchestrator/crewSupervisorOptions";

type Environments = NonNullable<CrewSupervisorOptions["environments"]>;

const none = async (): Promise<never> => {
  throw new Error("This world has no cloud sandbox.");
};

/** What takes a task out of a cloud sandbox, for a stand-in's containers: a test whose task has none and calls one fails. */
export const NO_CLOUD_SANDBOX: Pick<Environments, "bringHome" | "leaveCloud" | "deleteLeft"> = {
  bringHome: none,
  leaveCloud: none,
  deleteLeft: none,
};
