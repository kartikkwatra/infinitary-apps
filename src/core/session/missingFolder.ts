import { statSync } from "node:fs";
import type { TurnFailed } from "@shared/events";
import type { ControlProfile } from "./session";

/**
 * `dir` when no folder is there; one the system will not say of, such as one
 * it refuses to read, is not called missing. Read at once: a client that
 * cannot start sends its failure and the turn's end back to back, and the end
 * must already know.
 */
export function missingFolder(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    return statSync(dir).isDirectory() ? undefined : dir;
  } catch (caught) {
    const { code } = caught as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? dir : undefined;
  }
}

/**
 * A failed turn with the missing folder its session runs in named beside it
 * (`folderMissing`). Read only once a turn failed: each backend words the
 * failure its own way, or its client library's. A failure its backend typed
 * keeps that reason alone, and so does one a backend tells only in prose,
 * which can be its sign-in's or its provider's.
 */
export function withMissingFolder(
  event: TurnFailed,
  dir: string | undefined,
  profile: Pick<ControlProfile, "failureSignals">,
): TurnFailed {
  if (
    profile.failureSignals !== "typed" ||
    event.cutOff ||
    event.contextOverflow ||
    event.refused ||
    event.replyRefused ||
    event.bypassWithheld ||
    event.cut
  )
    return event;
  const folderMissing = missingFolder(dir);
  return folderMissing === undefined ? event : { ...event, folderMissing };
}
