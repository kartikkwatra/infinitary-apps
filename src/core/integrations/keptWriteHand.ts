import type { KeptWriteHand } from "../orchestrator/keptWriteThrough";
import type { IntegrationsService } from "./service";

/**
 * Where the gateway sends a task's kept github_write (docs/forge.md, "A
 * write that asks"): the write action of the connection whose sign-in
 * would send it, called as the task, so the same write gets the same
 * answer through github_write and through the integrations call. A task
 * whose computer does not take a reason (`github-write-reason.md`) keeps
 * today's ask.
 */
export function keptWriteHand(
  integrations: Pick<
    IntegrationsService,
    "call" | "connectionSending" | "auditWords" | "crewMode" | "reviewWrite"
  >,
  takesReason: (taskId: string) => boolean,
): KeptWriteHand {
  return {
    connection: (taskId, signIn) =>
      takesReason(taskId) ? integrations.connectionSending(signIn) : undefined,
    ask: async (taskId, connection, input, reason, standing, handed) => {
      const answer = await integrations.call(
        { kind: "task", taskId },
        connection,
        "write",
        input,
        reason,
        standing,
        handed,
      );
      return {
        text: answer.text,
        ...(answer.refused ? { refused: answer.refused } : {}),
        ...(answer.asking ? { asking: true } : {}),
      };
    },
    mode: (taskId) => integrations.crewMode(taskId),
    review: (taskId, call) => integrations.reviewWrite(taskId, call),
    sentOnWords: (taskId, connection, input, outcome) =>
      integrations.auditWords(taskId, connection, input, outcome),
  };
}
