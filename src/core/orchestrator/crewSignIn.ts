import { type CutOff, isAuthFailureMessage } from "@shared/authFailure";
import {
  type ClaudeAccessSource,
  claudeAccessRefusedText,
  type GatewayRefusal,
} from "@shared/claudeAccess";
import { isCustomApiProvider } from "@shared/customApi";
import { gatewayRefusalText, gatewayWayText } from "@shared/gatewayRefusal";
import * as m from "@shared/i18n/messages.generated";
import { type SaidPart, wordSaid } from "@shared/i18n/said";
import { PROVIDER_CATALOG } from "@shared/providers";
import type { ControlProfile } from "../session/session";

/**
 * Whether a failed turn needs the captain's sign-in. A backend that reports
 * typed failures is read by its class alone - a failure without one is never
 * a sign-in, whatever its words say (a session that exits is a session
 * failure); a prose backend goes through the one prose classifier.
 */
export function isSignInFailure(
  profile: ControlProfile | undefined,
  error: string,
  cutOff?: CutOff,
): boolean {
  if (cutOff) return cutOff.class === "signed_out";
  if (profile?.failureSignals === "typed") return false;
  return isAuthFailureMessage(error);
}

/**
 * The provider a sign-in card names: the session's own while it knows one
 * the app offers, else the one the task's record keeps (`provider/id`). A Pi
 * session whose custom connection has no runtime no longer knows its
 * provider (it reads "unknown").
 */
export function signInProvider(
  session: string | undefined,
  recorded: string | null | undefined,
): string | undefined {
  const known = (provider: string | undefined) =>
    provider &&
    (isCustomApiProvider(provider) || PROVIDER_CATALOG.some((entry) => entry.id === provider))
      ? provider
      : undefined;
  return known(session) ?? known(recorded?.split("/")[0]);
}

/**
 * The sign-in card's body, in product words from what the host knows - the
 * crewmate's provider and connection - and never the failure's own text: a
 * client's words name a terminal command, and Pi's add its sign-in
 * instructions and paths into the app's files. The raw text stays on the
 * task's timeline and behind its feed line. A custom connection is named,
 * with the way to check it again, since a sign-in is not what it needs.
 * A task on another computer runs on that computer's own sign-in (`where`), so
 * that is where the captain signs in again (docs/helper.md, "Its own
 * sign-ins"); this Mac's own account is not the one that lapsed. Claude access
 * set up for Claude Code (`access`) is renewed where the person renews it for
 * Claude Code, never with a sign-in here. An address in those settings that
 * refused the request (`gateway`) is named with its own words.
 */
export function signInCardText(facts: {
  where: string | undefined;
  /** `where` as a fact, for the words that are in the catalog. */
  whereSaid?: SaidPart | undefined;
  provider: string | undefined;
  label: string | undefined;
  access: ClaudeAccessSource | undefined;
  gateway: GatewayRefusal | undefined;
}): string {
  const { where, provider, label, access, gateway } = facts;
  const crewmate = where ? `The crewmate ${where}` : "The crewmate";
  if (provider && isCustomApiProvider(provider)) {
    const connection = label ? `${label}, your custom connection` : "its custom connection";
    return `${crewmate} could not reach ${connection}. In Settings → Intelligence, press Edit on ${label ? "it" : "that connection"}${where ? ` ${where}` : ""}, then Save to check it again.`;
  }
  if (gateway) {
    const words = { refusal: gatewayRefusalText(gateway), way: gatewayWayText(gateway) };
    return facts.whereSaid
      ? m.cardGatewayCrewThere({ ...words, where: wordSaid(facts.whereSaid) ?? "" })
      : m.cardGatewayCrew(words);
  }
  if (access) return claudeAccessRefusedText(crewmate, access, where);
  const name = PROVIDER_CATALOG.find((entry) => entry.id === provider)?.name;
  return `${crewmate} could not reach ${name ?? "its subscription"}, which needs you to sign in again${where ? ` ${where}` : ""}.`;
}
