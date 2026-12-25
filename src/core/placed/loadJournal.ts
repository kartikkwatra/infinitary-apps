import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import type { LoadDemand } from "@shared/load";

/** The journal keeps its newest lines within this size; the oldest half drops. */
export const JOURNAL_MAX_BYTES = 1024 * 1024;
/** The line's journal sits beside its saved holds. */
export const JOURNAL_FILE = "journal.jsonl";

/** A journal line about the whole line, naming no run: it stopped, and why, or it saved again. */
export type LineJournalEntry = { at: string; event: "stopped" | "resumed"; why: string };

/** One journal line: what the line did, to which run, and what it compared against. */
export type LoadJournalEntry = {
  at: string;
  event:
    | "wait"
    | "admit"
    | "blocked"
    | "raise"
    | "exited"
    | "lapse"
    | "release"
    | "refuse"
    | "unread";
  taskId: string;
  hold?: string;
  demand?: LoadDemand;
  /** What the line reserves for the run where that is not its declaration. */
  reserve?: LoadDemand;
  /** What the line had left to give when it compared, or null without a fresh normal reading. */
  capacity?: LoadDemand | null;
  /**
   * installed: judged against installed memory with nothing running; override: a recorded
   * override passed it; scheduler-off: the computer's System resource scheduler is off, so
   * the line compared nothing and admitted it at its claim.
   */
  basis?: "capacity" | "installed" | "override" | "scheduler-off";
  /** Blocked front's passing rule: window while smaller runs may pass (PASSING_WINDOW_MS), closed after it. */
  passing?: "window" | "closed";
  pressure?: string;
  /** A run held because its task's disk read this many free bytes, under the floor. */
  diskFreeBytes?: number;
  running?: number;
  ahead?: number;
  /** The run's task priority when it is not normal (2): 0 urgent, 1 high, 3 low. */
  priority?: number;
  /** A passing admission: the hold first in line that it started ahead of. */
  passed?: string;
  residentBytes?: number;
  /** A running hold's highest summed resident memory over the readings that measured it. */
  peakBytes?: number;
  /** Processors a running hold used on average over its readings. */
  usedCpu?: number;
  /** How many readings measured the running hold; 0 when the run ended before the first. */
  readings?: number;
  /** The app restarted while the hold ran, so its peak and readings count only readings since. */
  countedSinceRestart?: true;
  why?: string;
};

/** Diagnostic only: a failed journal write never changes admission. */
export function appendJournal(file: string, entry: object): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    if (statSync(file).size <= JOURNAL_MAX_BYTES) return;
    const text = readFileSync(file);
    const tail = text.subarray(text.length - JOURNAL_MAX_BYTES / 2);
    const temporary = `${file}.new`;
    writeFileSync(temporary, tail.subarray(tail.indexOf(10) + 1), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    // The journal is a record for reading later; the line's saved holds remain the truth.
  }
}
