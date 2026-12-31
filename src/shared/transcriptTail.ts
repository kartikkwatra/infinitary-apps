import type {
  CrewTranscript,
  CrewTranscriptHeld,
  CrewTranscriptRead,
  CrewTranscriptTail,
} from "./crewTranscript.ts";

/** How a reader keeps a crewmate's transcript up to date from the lines that moved, apart from the transcript's schemas (crewTranscript.ts). */

/** Whether a read answered that the transcript its reader holds still stands. */
export const transcriptHeld = (read: unknown): read is CrewTranscriptHeld =>
  typeof read === "object" && read !== null && (read as { unchanged?: unknown }).unchanged === true;

/** Whether a read answered with the lines from the first one that moved. */
export const transcriptTail = (read: unknown): read is CrewTranscriptTail =>
  typeof read === "object" &&
  read !== null &&
  typeof (read as { from?: unknown }).from === "number";

/**
 * The transcript a tail stands for, applied to the one its reader holds;
 * null when it does not fit that one, such as a tail of another base, so
 * the reader reads the whole transcript again.
 */
export function withTail(held: CrewTranscript, tail: CrewTranscriptTail): CrewTranscript | null {
  const shift = tail.earlier - held.earlier;
  if (
    tail.taskId !== held.taskId ||
    tail.base !== held.revision ||
    shift < 0 ||
    shift + tail.from > held.lines.length
  )
    return null;
  return {
    taskId: tail.taskId,
    earlier: tail.earlier,
    lines: [...held.lines.slice(shift, shift + tail.from), ...tail.lines],
    revision: tail.revision,
  };
}

/**
 * What a reader holds after a read that named `held`'s revision: `held`
 * itself when the answer says it still stands, the new transcript, or null
 * when a tail does not fit it.
 */
export function transcriptAfter(
  held: CrewTranscript,
  read: CrewTranscriptRead,
): CrewTranscript | null {
  if (transcriptHeld(read)) return read.revision === held.revision ? held : null;
  if (transcriptTail(read)) return withTail(held, read);
  return read;
}
