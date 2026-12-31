import { type AllowWhy, dayStart } from "@shared/allowMenu";
import { placeOf } from "@shared/placeFacts";
import type { IntegrationAllowance, IntegrationAsk, PlaceFacts } from "@shared/writeAsk";
import type { ModeKeep } from "../yeses/outsideYeses";
import type { PastAsks } from "./askStore";

/**
 * The allowance no longer binds: the person changed the action's rule, the
 * action changed, or the connection was signed in again since, which the card
 * says only as ended.
 */
export type EndedYes = "rule" | "changed" | "sign-in";

/**
 * Why a task's call waits on the person's card (docs/integrations.md, "Why it
 * asks"). Its caller, the one consent check, decided to ask and passes what
 * it decided on.
 */
export function whyActionAsks(facts: {
  connection: string;
  action: string;
  /** The place the call reaches, where its kind names one. */
  place?: PlaceFacts;
  mode?: ModeKeep;
  /** The same call from a task meant to change things would have gone. */
  onlyAnswers?: boolean;
  /** The task's allowances of this action, each with how it ended, if it did. */
  allowances: readonly { allowance: IntegrationAllowance; ended?: EndedYes }[];
  /** The asks the person answered, of this task and of the others in its project. */
  past: PastAsks | undefined;
  now: number;
}): AllowWhy {
  const { mode, allowances, past } = facts;
  if (mode) return { reason: "once" in mode ? "ask-first" : "reviewed" };
  if (facts.onlyAnswers) return { reason: "only-answers" };
  const live = allowances.filter(({ ended }) => !ended);
  if (live.length)
    return {
      reason: live.every(({ allowance }) => elsewhere(placeOf(allowance), facts.place))
        ? "other-place"
        : "other-request",
    };
  const ended = allowances.at(-1)?.ended;
  if (ended) return { reason: "ended", ...(ended === "sign-in" ? {} : { how: ended }) };
  const same = (ask: IntegrationAsk) =>
    ask.by === undefined &&
    ask.connection === facts.connection &&
    ask.action === facts.action &&
    (ask.outcome?.kind === "ran" || ask.outcome?.kind === "allowed");
  const own = past?.own
    .filter(same)
    .sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0))
    .at(-1);
  if (own) return own.given === "once" ? { reason: "once" } : { reason: "ended" };
  const today = dayStart(facts.now);
  const others = (past?.others ?? []).filter((asks) =>
    asks.some((ask) => same(ask) && (ask.sentAt ?? 0) >= today),
  );
  return { reason: "first", others: others.length };
}

/** Whether a yes is known to be for another place: not when it covers another kind of request here, nor when either names no place. */
function elsewhere(yes: PlaceFacts | undefined, call: PlaceFacts | undefined): boolean {
  if (!yes || !call) return false;
  return yes.container === undefined && call.container === undefined
    ? yes.path !== call.path
    : yes.container !== call.container;
}
