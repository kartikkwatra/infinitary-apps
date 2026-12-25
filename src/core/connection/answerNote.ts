/**
 * Which answer to another computer or phone this process is making now, told
 * to whatever keeps it for a crash file (docs/crash-file.md). An answer is
 * made in one synchronous stretch, so one note at a time is enough.
 */
type KeepNote = (channel: string | null) => void;

let keepNote: KeepNote = () => {};

/** Hands each note to `keep` from now on: the channel as an answer begins, null once it is made. */
export function keepAnswerNotes(keep: KeepNote): void {
  keepNote = keep;
}

/**
 * Runs `make` with `channel` noted. The channel must be one this app defines:
 * a name the other end made up could carry its words into a crash file.
 */
export function whileAnswering<T>(channel: string, make: () => T): T {
  keepNote(channel);
  try {
    return make();
  } finally {
    keepNote(null);
  }
}
