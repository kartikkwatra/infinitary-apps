import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Held } from "./loadRunCalls";
import { LoadStoreFailure, stopCauseOf } from "./loadStopped";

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
