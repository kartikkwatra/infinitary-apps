import type { InvokeResponse } from "@shared/ipc";
import type { CallLive } from "@shared/liveVoice";
import type { SecretDecision } from "@shared/secrets";
import type { Outcome } from "./heldAnswers";
import type { FrameAbout } from "./outbox";

/** The answers a phone or window waits on to open a call and to know its speech is heard. */
const CALL_ANSWERS: ReadonlySet<string> = new Set([
  "inf:settings:live-voice",
  "inf:call:start",
  "inf:call:audio",
  "inf:call:card",
  "inf:call:moved",
  "inf:call:output",
  "inf:call:end",
]);

/**
 * The short answers a click waits on that may go ahead of pushes still on
 * their way (`answers-between-parts.md`). An answer joins this list only when
 * nothing it says of a card or a task could be contradicted by a push it
 * passes. So a choice's answer goes ahead only when the choice was taken: a
 * refusal brings the pressed card back, and the push it would pass may be the
 * very one that changed or took down that card. `value` is an answer that is
 * no error.
 */
const CLICK_ANSWERS: ReadonlyMap<string, (value: unknown) => boolean> = new Map([
  ["inf:cards:act", choiceTaken],
  // What waits for this device's own yes, which its confirmation prompt waits on.
  ["inf:secrets:approvals", () => true],
  ["inf:secrets:decide", useAllowed],
]);

export function answerAbout(channel: string, outcome: Outcome): FrameAbout {
  if (CALL_ANSWERS.has(channel)) return "call";
  return outcome.ok && CLICK_ANSWERS.get(channel)?.(outcome.value) ? "click" : "result";
}

/** Taken, and opening no task's browser, whose answer names a card and a task, as `callLiveAbout`'s `browser` does. */
function choiceTaken(value: unknown): boolean {
  const { refusal, effect } = value as InvokeResponse<"inf:cards:act">;
  return refusal === undefined && effect?.target !== "browser";
}

/** The states every window reads as its Allow taken (`MacApprover`); a yes that was not saved reads as a refusal. */
function useAllowed(value: unknown): boolean {
  const { state, notKept } = value as SecretDecision;
  return notKept === undefined && (state === "executing" || state === "completed");
}

/**
 * A move, a lit button and an opened browser name a card or a task that a
 * push still on its way may be bringing, so they keep their place behind it;
 * everything else a call says stands on its own.
 */
export function callLiveAbout(live: CallLive): FrameAbout {
  return live.kind === "move" || live.kind === "armed" || live.kind === "browser" ? "live" : "call";
}
