import { randomUUID } from "node:crypto";

/** An environment's id says whose it is, so that one found at a provider is told from another task's. */
export const newEnvironmentId = (taskId: string) => `${taskId}-${randomUUID().slice(0, 8)}`;

export const taskOfEnvironment = (id: string) => id.slice(0, id.lastIndexOf("-"));
