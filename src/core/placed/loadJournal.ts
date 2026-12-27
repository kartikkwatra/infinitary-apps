import { mkdirSync } from "node:fs";
import { appendFile, readFile, rename, stat, truncate, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { LoadDemand } from "@shared/load";

/**
 * The journal keeps its newest lines within this size; the oldest half drops.
 * The half left holds about a thousand runs, which forecasts learn from.
 */
export const JOURNAL_MAX_BYTES = 3 * 1024 * 1024;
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
    | "unread"
    /** The range a run's forecast gave as it joined. */
    | "forecast"
    /** One check inside a running run, with the time its script reported. */
    | "check";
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
  /** A digest naming the run's command in its folder of its project; it holds no words. */
  command?: string;
  /** The names of the checks, tests and build steps the run's words hold. */
  steps?: string[];
  /** Whether its starter declared it able to leave this computer. */
  canLeave?: boolean;
  /** A forecast's 10th, 50th and 90th of 100 quantiles of the run's minutes. */
  range?: [number, number, number];
  /** Whether a forecast added up the run's checks or read its past runs. */
  from?: "history" | "checks";
  /** An ended run's real time, from its admission to its program's end. */
  ranMinutes?: number;
  /** A run released as admitted whose wrapper was never told to start it. */
  ran?: false;
  /** A check's name and the seconds it took. */
  check?: string;
  seconds?: number;
};

/**
 * The entries waiting for each journal being written, and the end of that
 * writing. Kept by file, not by line, so a line opened on the file an earlier
 * one still writes, as after a restart in one process, adds its entries behind
 * that line's.
 */
const writing = new Map<string, { waiting: string[]; ended: Promise<void> }>();

/**
 * Adds an entry behind every entry given before it, and returns before the
 * disk is asked: one append on the main thread held the app for 2.3 seconds
 * while the disk was busy (INF-17611). The entry is read now, so a later
 * change to it changes nothing written.
 * Diagnostic only: a failed journal write never changes admission.
 */
export function appendJournal(file: string, entry: object): void {
  const line = `${JSON.stringify(entry)}\n`;
  const current = writing.get(file);
  if (current) {
    current.waiting.push(line);
    return;
  }
  const waiting = [line];
  writing.set(file, { waiting, ended: writeWaiting(file, waiting) });
}

/** Resolves once every entry given so far is in the journal, or its write failed. */
export function journalWritten(file: string): Promise<void> {
  return writing.get(file)?.ended ?? Promise.resolve();
}

/** One line's journal: where it is, its entries, and when they are written. */
export class LoadJournal {
  constructor(private readonly file: string) {
    try {
      // Once, here: an entry written after the folder is gone never makes it again.
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    } catch {
      // The line's first save makes the folder or stops the line; the journal alone never does.
    }
  }

  add(entry: object): void {
    appendJournal(this.file, entry);
  }

  /** Resolves once every entry given so far is written: a quit waits for it. */
  written(): Promise<void> {
    return journalWritten(this.file);
  }
}

async function writeWaiting(file: string, waiting: string[]): Promise<void> {
  // The entries one pass gives in this turn go to the disk in one write.
  await Promise.resolve();
  while (waiting.length) await writeLines(file, waiting.splice(0));
  // In the same turn as the last look at `waiting`, so no entry joins a finished writing.
  writing.delete(file);
}

async function writeLines(file: string, lines: string[]): Promise<void> {
  try {
    const before = await sizeOf(file);
    const text = lines.join("");
    try {
      await appendFile(file, text, { mode: 0o600 });
    } catch (error) {
      // A full disk can take part of a line, and the next entry would join that piece.
      await truncate(file, before);
      throw error;
    }
    if (before + Buffer.byteLength(text) <= JOURNAL_MAX_BYTES) return;
  } catch {
    // Each again by itself, so one the disk refuses takes no other with it.
    if (lines.length > 1) for (const line of lines) await writeLines(file, [line]);
    return;
  }
  try {
    const text = await readFile(file);
    const tail = text.subarray(text.length - JOURNAL_MAX_BYTES / 2);
    const temporary = `${file}.new`;
    await writeFile(temporary, tail.subarray(tail.indexOf(10) + 1), { mode: 0o600 });
    await rename(temporary, file);
  } catch {
    // Still whole, only longer: the next entry trims it.
  }
}

/** Only a missing file is empty: read as empty, any other would be cut to nothing by a failed append. */
async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}
