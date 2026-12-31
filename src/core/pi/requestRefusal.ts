import type { AssistantMessage } from "@earendil-works/pi-ai";
import { spentRefusalOf } from "@shared/authFailure";
import { isProviderRefusal, isRefusedStatus, isSpentAllowance } from "@shared/plainProblem";

/** What a request's client named beside its words: its last HTTP status and its error's codes. */
export type RefusalSignals = { status?: number; codes: string[] };

/**
 * The stop reasons that are the model or its provider's filter declining to
 * answer, as each provider names them (`rawStopReason`): Anthropic, OpenAI
 * and those that speak its styles, Google and Amazon Bedrock.
 */
const DECLINED_STOPS: ReadonlySet<string> = new Set([
  "refusal",
  "sensitive",
  "content_filter",
  "incomplete.content_filter",
  "content_filtered",
  "guardrail_intervened",
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
  "MODEL_ARMOR",
]);

/**
 * The error codes that are a refusal wherever they arrive, a stream that had
 * already answered 200 included: the type both OpenAI and Anthropic give a
 * request they will not take, and OpenAI's own codes for what was asked.
 */
const REFUSED_CODES: ReadonlySet<string> = new Set([
  "invalid_request_error",
  "invalid_prompt",
  "data_residency_mismatch",
  "bio_policy",
  "misalignment_policy_violation",
]);

/** Keeps the status and codes of an error a provider's raw stream carries. */
export function readRefusalSignals(data: unknown, signals: RefusalSignals): void {
  const event = objectOf(data);
  if (!event) return;
  const failure = event.type === "response.failed" ? objectOf(event.response) : event;
  const error = objectOf(failure?.error);
  if (!error && event.type !== "error") return;
  // The Codex client's connection answers a failed request in one event, its HTTP status inside.
  const status = event.status ?? event.status_code;
  if (typeof status === "number") signals.status = status;
  for (const code of [event.code, error?.type, error?.code])
    if (typeof code === "string") signals.codes.push(code);
}

/**
 * A 403 is how a moderation, a content filter and a firewall's block page
 * answer too, so on a summary it counts: the next ordinary request says
 * whether the account is refused everything (`SummaryRefusals`). An ordinary
 * turn's 403 stays a sign-in's (`isRefusedStatus`).
 */
const refusesSummary = (status: number) => status === 403 || isRefusedStatus(status);

/**
 * Whether the provider or its model refused a failed summary. A spent
 * allowance is ruled out first. Then its status decides where the client named
 * one, however the words read; else the codes and then the words do, where a
 * sign-in the provider did not accept and an outage are no refusal, since each
 * has a way back of its own. A request too large for the window is its
 * caller's to rule out first (`failedTooLarge`).
 */
export function readRefusal(message: AssistantMessage, signals: RefusalSignals): boolean {
  if (message.stopReason !== "error") return false;
  if (DECLINED_STOPS.has(message.rawStopReason ?? "")) return true;
  const words = message.errorMessage ?? "";
  if (isSpentAllowance(words) || spentRefusalOf(message.provider, words)) return false;
  if (signals.status !== undefined && signals.status >= 400) return refusesSummary(signals.status);
  // Anthropic's client hands over no raw event for an error inside a started stream: it throws the
  // event's own text, so the code is in the words.
  const written: RefusalSignals = { codes: [...signals.codes] };
  readRefusalSignals(jsonIn(words), written);
  if (written.status !== undefined) return refusesSummary(written.status);
  return written.codes.some((code) => REFUSED_CODES.has(code)) || isProviderRefusal(words);
}

function jsonIn(words: string): unknown {
  try {
    return JSON.parse(words);
  } catch {
    return undefined;
  }
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
