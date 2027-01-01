import { cutText } from "@shared/textCut";
import { fetchFailureKind, withoutSignIn } from "../workspace/fetchFailure";
import { gitFailure } from "../workspace/git";

/** Room for a fetch's folder, address and both of its refs, and an end to a commit's words. */
const COMMAND_CHARS = 1_000;

/**
 * `caught`, saying what the app was at when git failed, ahead of what a step inside it already
 * said. The failure itself is kept, since its
 * exit code and what git wrote say what the next pass does.
 */
export function whileAt(caught: unknown, at: string): unknown {
  if (!(caught instanceof Error)) return caught;
  const { at: inner } = caught as { at?: unknown };
  return Object.assign(caught, { at: typeof inner === "string" ? `${at}: ${inner}` : at });
}

/**
 * A failed git command as the app's log says it: what the app was at, the command with every ref
 * it names, and whether the time limit ended it or what git said, with no sign-in of an address.
 */
export function failedRead(caught: unknown): string {
  const { at, cmd } = caught as { at?: unknown; cmd?: unknown };
  // i18n-exempt: for the app's log, never shown to a person
  const limit = "ended by its time limit";
  const why =
    typeof cmd === "string"
      ? `${cutText(cmd, COMMAND_CHARS)}: ${fetchFailureKind(caught) === "timeout" ? limit : said(caught)}`
      : gitFailure(caught);
  return withoutSignIn(typeof at === "string" ? `${at}: ${why}` : why);
}

/** Git's own line; one that wrote nothing has only its exit code to say. */
function said(caught: unknown): string {
  const { stderr, code } = caught as { stderr?: unknown; code?: unknown };
  return typeof stderr === "string" && stderr.trim() ? gitFailure(caught) : `failed (${code})`;
}
