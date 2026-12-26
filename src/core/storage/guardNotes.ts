/**
 * The data keys of the notes a once-only guard reads back before it writes
 * the same line again, or before it answers whether that line was written.
 * Compaction keeps every note holding one of them (`COMPACTION_CANDIDATE`):
 * past the cap it folds a line in the write that adds it, so a guard whose
 * note could fold would read it as never written. A merge card held for its
 * checks wrote its note again on each recheck that way, without end, and
 * nothing else in the app ran (#1784).
 *
 * `hasNoteWith` takes only these keys. A guard that finds its note any other
 * way adds its key here too.
 */
export const GUARD_NOTE_KEYS = [
  // A reworked merge card held for its new version's checks (`CardRelease`).
  "reworkHeld",
  // What became of a closed task's temporary folder (`TaskTempFiles`).
  "tempRemoved",
  "tempKept",
  "tempPending",
  // A closed task's other files, which another computer reports again after
  // the home restarts (`ClosedTaskFiles`).
  "keptFiles",
  "removedFiles",
  // What a close left running or registered on a computer (`noteLeftovers`).
  "leftoversComputerId",
  // The task that Start again filed in place of this one (`TaskStarts.startAgain`).
  "startAgain",
  // The automation run that started the task (`TaskCapture.saveStartedRun`).
  "startedRun",
  // A wait for a model, and the move that ends it: the newest of the two
  // says whether the wait was told (`ModelReroutes.waitForModel`).
  "modelWait",
  "rerouted",
  // Why main's checks could not be read for a waiting task (`MainCheckWatcher`).
  "mainCheckReadProblem",
] as const;

export type GuardNoteKey = (typeof GUARD_NOTE_KEYS)[number];

/** A note a once-only guard reads back; NULL for a note with no valid data. */
// i18n-exempt: SQL, never shown to a person
export const GUARD_NOTE = `kind = 'note' AND CASE WHEN json_valid(data_json) THEN
  ${GUARD_NOTE_KEYS.map((key) => `json_type(data_json, '$.${key}') IS NOT NULL`).join("\n  OR ")}
END`;
