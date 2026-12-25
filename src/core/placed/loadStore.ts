import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LoadStopCause } from "@shared/load";
import type { Held } from "./loadRunCalls";

// i18n-exempt: served to crewmates in a refused claim and written to the journal, never shown in the window
export const STOP_WORDS: Record<LoadStopCause, string> = {
  "disk-full": "the disk has no space left",
  "not-writable": "the app cannot write its load folder",
  unreadable: "the saved holds file cannot be read",
  other: "saving them failed",
};

/**
 * A save of the holds that did not land. Only this stops the line; any other
 * error in a pass is logged and the next pass goes on (#1536).
 */
export class LoadStoreFailure extends Error {
  constructor(
    readonly stopCause: LoadStopCause,
    options: { cause: unknown },
  ) {
    super(refusalOf(stopCause), options);
  }
}

export function refusalOf(cause: LoadStopCause): string {
  return `The computer's load holds could not be kept: ${STOP_WORDS[cause]}; nothing started.`;
}

function stopCauseOf(error: unknown): LoadStopCause {
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case "ENOSPC":
    case "EDQUOT":
      return "disk-full";
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "not-writable";
    default:
      return "other";
  }
}

/** Writes the holds beside the file, then renames, so a quit mid-write leaves the last ones whole. */
export function saveHolds(file: string, next: readonly Held[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.new`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    throw new LoadStoreFailure(stopCauseOf(error), { cause: error });
  }
}
