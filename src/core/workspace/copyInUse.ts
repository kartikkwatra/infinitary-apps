import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";

/**
 * A working copy the system refused to move out of its path, as Windows
 * refuses a folder a program works in or holds a file of. It stays whole:
 * deleting it file by file would take every file the program does not hold
 * from under it, the ones git ignores for good (#3565).
 */
export class CopyInUse extends SaidError {
  constructor(
    /** The refusal in the system's own words, for the record and the log. */
    readonly reason: string,
  ) {
    super(saidPart("crewmateCopyInUse"));
  }
}

/** The codes a refused rename carries while something holds the folder: Windows' sharing refusals reach Node as any of them. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

/** The error to throw for a rename that was refused: `CopyInUse` when something holds the folder, else the refusal itself. */
export function renameRefusal(refused: unknown): unknown {
  const code = (refused as NodeJS.ErrnoException | null)?.code;
  return code && HELD.has(code)
    ? new CopyInUse(refused instanceof Error ? refused.message : String(refused))
    : refused;
}
