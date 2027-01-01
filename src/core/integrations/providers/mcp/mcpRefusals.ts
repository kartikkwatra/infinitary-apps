import {
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_KIND_NAMES } from "@shared/integrations";
import type { KeyUnavailable } from "../../../secrets/requests";
import { PlaceError } from "../../binding";
import { McpAddressError } from "./guardedFetch";
import { clip, clipStart } from "./mcpActions";
import { McpRunsError } from "./runs";
import { McpSignInError } from "./signIn";

/** Lines of a failed program's own words shown when it stops before answering. */
const STDERR_LINES = 4;

/** A server could not be reached or started; the message says why in the person's words, and `cause` is what failed. */
export class McpConnectError extends PlaceError {
  constructor(
    message: string,
    said?: string,
    override readonly cause?: unknown,
  ) {
    super(message, said);
  }
}

/** A server's sign-in ended: the person signs in again in Settings. */
export class McpSignedOutError extends McpConnectError {}

/**
 * Why Secrets could not hand over a kept key, each reason in its own words;
 * only a key that is really gone advises removing the server or signing in
 * again, so a working connection is never advised away.
 */
export function unavailableWords(
  why: KeyUnavailable | undefined,
  name: string,
  gone: "remove" | "sign-in",
): string {
  switch (why) {
    case "not-ready":
      return m.integrationsMcpKeyNotReady();
    case "locked":
      return m.integrationsMcpKeyLocked();
    case "gone":
      return gone === "remove"
        ? m.integrationsMcpKeyGoneRemove({ name })
        : m.integrationsMcpKeyGoneSignIn({ name });
    default:
      return m.integrationsMcpKeyUnreadable();
  }
}

/**
 * What failed beneath a version probe. Over HTTP the probe is a connection's
 * first request, and the MCP client replaces whatever ended it - this
 * binding's own refusal or Node's error with its code - with an error of its
 * own that keeps the original only as `cause`.
 */
function beneathProbe(error: unknown): unknown {
  return SdkError.isInstance(error) && error.code === SdkErrorCode.EraNegotiationFailed
    ? (error.cause ?? error)
    : error;
}

export function wordsOf(thrown: unknown, link?: { slack?: true; stderr: string }): string {
  const error = beneathProbe(thrown);
  if (
    error instanceof McpAddressError ||
    error instanceof McpRunsError ||
    error instanceof McpConnectError ||
    error instanceof McpSignInError
  )
    return error.message;
  if (
    error instanceof UnauthorizedError ||
    (SdkHttpError.isInstance(error) && [401, 403].includes(error.status))
  )
    return `The server asks for a sign-in, which an ${INTEGRATION_KIND_NAMES.mcp} added here cannot give yet.`;
  if (SdkHttpError.isInstance(error) && error.status === 404)
    return "Nothing answers at that address.";
  // Slack answers 400 to every request from an app whose MCP switch is off.
  if (link?.slack && SdkHttpError.isInstance(error) && error.status === 400)
    return m.integrationsSlackMcpOff();
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "That program could not be found on this computer.";
  if (code && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(code))
    return "The server's certificate could not be verified.";
  if (
    code &&
    ["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ECONNRESET", "ETIMEDOUT"].includes(code)
  )
    return "The server could not be reached.";
  // Its last few lines, since a program's last line alone is often only where its log went.
  const said = (link?.stderr ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-STDERR_LINES)
    .join(" ");
  if (said && isClosed(error))
    return `The program stopped before it answered. It said: ${clipStart(said, 400)}`;
  if (error instanceof ProtocolError)
    return m.integrationsMcpAnsweredError({ why: clip(error.message, 200) });
  const why = clip(thrown instanceof Error ? thrown.message : String(thrown), 200);
  if (said) return m.integrationsMcpProgramAnswered({ why, said: clipStart(said, 400) });
  return `The server did not answer as an MCP server: ${why}`;
}

/** The connection ended with a request still waiting: for a program, it stopped. */
function isClosed(error: unknown): boolean {
  return (
    SdkError.isInstance(error) &&
    (error.code === SdkErrorCode.ConnectionClosed || error.code === SdkErrorCode.NotConnected)
  );
}

/** The refusal a failed connect or listing shows the person, holding what failed for the log. */
export function connectError(
  error: unknown,
  link?: { slack?: true; stderr: string },
): McpConnectError {
  return new McpConnectError(wordsOf(error, link), undefined, error);
}

/**
 * Why a server did not connect, for the app's log: the app's and the
 * library's own words, and of a server's error only its code, since what a
 * server answers and a program writes to stderr can hold a key.
 */
export function loggedWhy(thrown: unknown): string {
  const error = beneathProbe(thrown);
  if (error instanceof McpConnectError && error.cause !== undefined) return loggedWhy(error.cause);
  // i18n-exempt: the app's log, which stays English
  if (error instanceof ProtocolError) return `the server answered with error ${error.code}`;
  // i18n-exempt: the app's log, which stays English
  if (SdkHttpError.isInstance(error)) return `the server answered with status ${error.status}`;
  const message = error instanceof Error ? error.message : String(error);
  return clip(message.replace(/\s+/g, " "), 1000);
}
