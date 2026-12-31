import { type ChangeEvent, type ChangeOutcome, pressOf } from "@shared/changePresses";
import { type InvokeChannel, invokeContract } from "@shared/ipc";
import { isLostAnswer } from "@shared/lostAnswer";

export type ChangeDoor = {
  follow(listener: (event: ChangeEvent) => void): () => void;
  /** Sends one request, telling the followers when it is a change. */
  send(
    channel: InvokeChannel,
    args: readonly unknown[],
    ask: () => Promise<unknown>,
  ): Promise<unknown>;
};

/** An answer that says no in its own words rather than by an error. */
function saysNo(answer: unknown): boolean {
  if (typeof answer !== "object" || answer === null) return false;
  return (
    ("refusal" in answer && typeof answer.refusal === "string") ||
    ("ok" in answer && answer.ok === false)
  );
}

/**
 * The one way every change request leaves a window's page, whatever its kind of
 * window (primitives/predicted-changes.md). A follower's own failure never
 * holds a request up: it surfaces by itself.
 */
export function createChangeDoor(): ChangeDoor {
  const listeners = new Set<(event: ChangeEvent) => void>();
  let ids = 0;
  const tell = (event: ChangeEvent) => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  };
  return {
    follow(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async send(channel, args, ask) {
      if (invokeContract[channel].effect !== "change" || listeners.size === 0) return ask();
      const id = ++ids;
      const press = pressOf(channel, args);
      tell({ phase: "sent", id, channel, ...(press ? { press } : {}) });
      const settled = (outcome: ChangeOutcome) => tell({ phase: "settled", id, channel, outcome });
      let answer: unknown;
      try {
        answer = await ask();
      } catch (error) {
        settled(isLostAnswer(error, channel) ? "lost" : "refused");
        throw error;
      }
      settled(saysNo(answer) ? "refused" : "accepted");
      return answer;
    },
  };
}
