import * as m from "./i18n/messages.generated.ts";
import type { WorkPosture } from "./workPosture.ts";

/**
 * The task waits only for a set time, the first mate's hold or its own
 * check-back, so views draw and count it idle (issue #1174). The state is read
 * too: a task put off until a date is idle under the same reason, and keeps its
 * Continue after an interruption.
 */
export function waitsForTime(
  posture: { state: string; reason: string } | null | undefined,
): boolean {
  return posture?.state === "active" && posture.reason === "timed-wait";
}

/** What a crewmate failing at its provider reads, on desktop and phone alike. */
export function atProviderWords(state: NonNullable<WorkPosture["atProvider"]>): string {
  return state === "stuck" ? m.taskPostureProviderStuck() : m.taskPostureProviderRetrying();
}

export function workPostureLabel(posture: WorkPosture): string {
  if (posture.critique)
    return posture.critique.model
      ? m.taskPostureCritique({ model: posture.critique.model })
      : m.taskPostureCritiqueStarting();
  if (posture.advice)
    return posture.advice.model
      ? m.taskPostureAdvice({ model: posture.advice.model })
      : m.taskPostureAdviceStarting();
  if (posture.maintainers) return m.taskPostureMaintainers();
  if (posture.putOff === "event" && posture.outside)
    return m.taskPosturePutOffEvent({ source: posture.outside });
  if (posture.putOff === "date") return m.taskPosturePutOffDate();
  if (posture.putOff === "word") return m.taskPosturePutOffWord();
  if (posture.review) {
    const { state, who } = posture.review;
    if (state === "changes")
      return who ? m.taskPostureChangesRequested({ who }) : m.taskPostureChangesRequestedUnnamed();
    return who ? m.taskPostureReview({ who }) : m.taskPostureReviewUnnamed();
  }
  if (posture.outside) return m.taskPostureWaitingFor({ who: posture.outside });
  if (posture.reason === "checks" && posture.batch) return m.taskPostureBatchCheck();
  if (posture.atProvider) return atProviderWords(posture.atProvider);
  if (posture.crashHeld) return m.taskPostureCrashHeld();
  const reasons: Record<WorkPosture["reason"], () => string> = {
    // The status word itself, so the reading drops it as the same words.
    turn: m.taskStatusWordWorking,
    job: m.taskPostureJob,
    checks: m.taskPostureChecks,
    guidance: m.taskPostureGuidance,
    settlement: m.taskPostureSettlement,
    "timed-wait": m.taskPostureTimedWait,
    // A supervision hold need not have a ready card; taskStatusOf owns that choice.
    captain: m.taskPostureCaptain,
    inactive: m.taskPostureInactive,
    access: m.taskPostureAccess,
    dependency: m.taskStatusBlocked,
    unobserved: m.taskPostureUnobserved,
  };
  return reasons[posture.reason]();
}
