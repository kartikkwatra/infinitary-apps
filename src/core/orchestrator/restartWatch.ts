import { englishOf, type Said, type SaidPart, said } from "@shared/i18n/said";
import type { CrewStatusEntry } from "../pi/crewTools";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

/**
 * A restart's outcome as its note says it, worded where it is shown. The
 * English of a resumed outcome is `RESTART_RESUMED_WORDS`, which readers of
 * the observation compare.
 */
export function restartOutcomeSaid(
  outcome: "pending" | "waiting" | "resumed" | "stopped",
  reason: string | SaidPart | undefined,
  reasonSaid?: SaidPart,
): Said {
  if (outcome === "resumed") return said("restartCarriedOn");
  if (outcome === "stopped") return said("restartStopped", { reason: reason ?? "" });
  return reasonSaid
    ? said("restartNotCarriedOn", { reason: reasonSaid })
    : said("restartWaiting", { reason: reason ?? "" });
}

/** What the restart watch reaches of the supervisor beyond its options. */
export type RestartWatchHost = {
  now(): number;
};

/**
 * The crew a restart or an update cut, watched until each carries on or
 * stops (INF-1272): when it was cut, and the last outcome its timeline
 * says. Observing boot recovery never sends guidance or wakes an agent;
 * writing or reading these facts only records what was seen.
 */
export class RestartWatch {
  /** Each watched task, by id: when it was cut, and the last outcome its timeline said. */
  private readonly restartObservations = new Map<string, { at: number; last?: string }>();

  constructor(
    private readonly options: Pick<CrewSupervisorOptions, "tasks">,
    private readonly host: RestartWatchHost,
  ) {}

  observe(taskId: string): void {
    this.restartObservations.set(taskId, { at: this.host.now() });
  }

  observing(taskId: string): boolean {
    return this.restartObservations.has(taskId);
  }

  /** The task's current watch, compared by identity: each `observe` starts a new one. */
  watchOf(taskId: string): object | undefined {
    return this.restartObservations.get(taskId);
  }

  /** Stops watching the task; with `watch`, only while that watch is still its current one. */
  forget(taskId: string, watch?: object): void {
    if (watch !== undefined && this.restartObservations.get(taskId) !== watch) return;
    this.restartObservations.delete(taskId);
  }

  observed(): IterableIterator<string> {
    return this.restartObservations.keys();
  }

  /** The latest durable observation, not an inference from the running flag. */
  restartFact(taskId: string): CrewStatusEntry["restart"] {
    const event = this.options.tasks.restartObservation(taskId);
    if (!event) return undefined;
    return { at: new Date(event.at).toISOString(), text: event.text };
  }

  recordRestartOutcome(
    taskId: string,
    outcome: "pending" | "waiting" | "resumed" | "stopped",
    /** Why it has not carried on: the app's own reason as a fact, or words such as an error's, as written. */
    reason?: string | SaidPart,
    /** A whole sentence's fact saying why it waits, which the note then closes with. */
    reasonSaid?: SaidPart,
  ): void {
    const observation = this.restartObservations.get(taskId);
    if (!observation) return;
    const fact = restartOutcomeSaid(outcome, reason, reasonSaid);
    const text = englishOf(fact);
    const reasonWords = typeof reason === "string" ? reason : reason && englishOf(reason);
    if (observation.last === text) return;
    observation.last = text;
    this.options.tasks.note(taskId, text, {
      news: outcome !== "pending",
      feed: outcome !== "pending",
      data: {
        journal: true,
        restartOutcome: {
          reopenedAt: observation.at,
          outcome,
          ...(reasonWords ? { reason: reasonWords } : {}),
        },
        said: fact,
      },
    });
    if (outcome === "resumed") this.restartObservations.delete(taskId);
  }
}
