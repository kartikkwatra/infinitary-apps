import type { GatewayRefusal } from "./claudeAccess";
import * as m from "./i18n/messages.generated";
import { type SaidPart, saidPart } from "./i18n/said";

/**
 * What every surface says when a 401 came back from an address Claude Code's
 * settings name (docs/claude-client.md, "An address that refuses"): the
 * account row, the cards, a kept message, a waiting task and a start that
 * could not be made.
 */

/** Who refused, with the refusal's own words: both possibilities until Anthropic accepts the sign-in itself. */
export function gatewayRefusalText({ source, said: words, accepted }: GatewayRefusal): string {
  if (source === "organization")
    return accepted
      ? m.accountsGatewayRefusedOrganization({ words })
      : m.accountsGatewayUnsureOrganization({ words });
  return accepted ? m.accountsGatewayRefusedOwn({ words }) : m.accountsGatewayUnsureOwn({ words });
}

/**
 * Whether a sign-in may be the way back: the refusal may be Anthropic's own,
 * passed on, until an allowance reading shows it accepts the sign-in.
 */
export function gatewayMayNeedSignIn({ accepted }: GatewayRefusal): boolean {
  return !accepted;
}

/** The way back for each cause the words name, by the button beside it. */
export function gatewayWayText(gateway: GatewayRefusal): string {
  const key =
    gateway.source === "organization"
      ? m.accountsGatewayWayOrganization()
      : m.accountsGatewayWayOwn();
  return gatewayMayNeedSignIn(gateway) ? `${key} ${m.accountsGatewayWaySignIn()}` : key;
}

/** A start no Claude account can serve while the refusal stands. */
export function gatewayCannotStartText(gateway: GatewayRefusal): string {
  return m.crewGatewayCannotStart({
    refusal: gatewayRefusalText(gateway),
    way: gatewayWayText(gateway),
  });
}

/** The plain line a failed turn keeps. It is saved as the 401 arrives, so it always names both possibilities. */
export function gatewayRefusalSaid({ source, said: words }: GatewayRefusal): SaidPart {
  return source === "organization"
    ? saidPart("feedGatewayRefusedOrganization", { words })
    : saidPart("feedGatewayRefusedOwn", { words });
}
