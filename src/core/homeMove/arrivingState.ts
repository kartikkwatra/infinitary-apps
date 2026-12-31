import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HELP_ADDRESS } from "@shared/sitePages";
import { writePrivate } from "../devices/identity";
import { pathExists, readFile } from "../plainFs";
import type { CopyingGit } from "./copyingGit";
import type { HandOverStep } from "./handOverJournal";
import { HOME_ARRIVING_DIR } from "./record";

/** A move's arrival in its folder, which every later ask of it answers (`arrived`). */
export const ARRIVED_FILE = "arrived.json";
/** Written before the destination changes anything of its own, and gone once the arrive finished or was undone. */
export const ARRIVING_FILE = "arriving.json";
/**
 * In a move's folder once a first mate is about to open the record the move
 * placed (`openArriving`): an undo then sets that record aside, since what
 * the first mate wrote is nowhere else. Without it only the move wrote there,
 * and the computer it left still has all of it.
 */
export const OPENED_FILE = "opened.json";

/** How far an arrive went, kept so an arrive cut short, even by a restart, is undone. */
export type Arriving = {
  /** What was placed stands where this computer's own record was: false before that, and once an undo cleared it. */
  aside: boolean;
  homeNumber: number | null;
  clones: string[];
  /** The last git that copied a project here, which may outlive an app that stopped meanwhile. */
  copying?: CopyingGit;
  /** Set before the first mate is started here: from then on it may run on the placed record. */
  starting?: boolean;
  /**
   * Every app of the version that wrote this asks `openArriving` before it
   * opens a record, so `OPENED_FILE` tells whether one did. An arrive an
   * earlier version began has no such word: a first mate may have run on it.
   */
  guarded?: true;
  /** A takeover, which this computer began itself: no old home asks after it. */
  takeover?: true;
  /** An undo began: no first mate opens what is left, and none is started again. */
  undoing?: true;
  /** Whether a first mate may have written on what was placed, once an undo looked (`mayBeWrittenOn`). */
  written?: boolean;
  /** The file or folder that kept the last undo from finishing. */
  held?: string;
  addresses?: string[];
  addingAddress?: true;
  /**
   * Set before Start at login here is: what it was, which an undo puts back,
   * and what the move asked, absent when it asked nothing.
   */
  login?: { was: boolean; asked?: boolean };
  /**
   * The hand-over of this computer's own work began: what it changed is noted
   * before each change in `HAND_OVER_STEPS_FILE` (`HandOverJournal`), and
   * `steps` holds only what an earlier version noted here, or an undo left.
   */
  handOver?: { steps: HandOverStep[] };
};

/** Writes how far the arrive in the move folder `dir` went, where a power cut cannot take it: it is known nowhere else. */
export function keepArriving(dir: string, state: Arriving): void {
  writePrivate(join(dir, ARRIVING_FILE), `${JSON.stringify(state)}\n`, { flush: true });
}

/** What a mark's text says, or null where a damaged drive, or a power cut under an earlier version, left it unreadable. */
function marked(text: string): Arriving | null {
  try {
    return JSON.parse(text) as Arriving;
  } catch {
    return null;
  }
}

/** How far the arrive in the move folder `dir` went; a damaged mark is refused by its name, and nothing is undone by a guess. */
export function readArriving(dir: string): Arriving {
  const file = join(dir, ARRIVING_FILE);
  const state = marked(readFileSync(file, "utf8"));
  if (!state)
    throw new Error(
      // i18n-exempt: a refusal's cause, crossing to a home that words the refusal itself
      `The computer the move went to cannot read ${file}, which says how far the move went, so it cannot take back what the move changed by itself. Leave that file where it is, and write to ${HELP_ADDRESS} for help.`,
    );
  return state;
}

/** Each move that ever left a folder in `arrivingDir`, by its name. A plain file there, such as one Finder leaves, is no move. */
export function movesIn(arrivingDir: string): string[] {
  try {
    return readdirSync(arrivingDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Each move's folder in the work folder `workDir`. */
function moveDirs(workDir: string): string[] {
  const dir = join(workDir, HOME_ARRIVING_DIR);
  return movesIn(dir).map((move) => join(dir, move));
}

/** Whether an arrive in the work folder `workDir` has begun and not yet finished or been undone. */
export function arriveUnderWay(workDir: string): boolean {
  return moveDirs(workDir).some((dir) => existsSync(join(dir, ARRIVING_FILE)));
}

/**
 * Whether `move`'s arrive in the work folder `workDir` may still be undone,
 * which puts back what it set aside: it began and has not arrived. A stop
 * between the arrival and the end of its note leaves both, and an arrival is
 * never undone.
 */
export async function arriveNeeds(workDir: string, move: string): Promise<boolean> {
  const dir = join(workDir, HOME_ARRIVING_DIR, move);
  return (
    (await pathExists(join(dir, ARRIVING_FILE))) && !(await pathExists(join(dir, ARRIVED_FILE)))
  );
}

/**
 * Whether a first mate opened the record a move placed, or may have, from
 * whether `OPENED_FILE` is there: an undo looks once, after it wrote `undoing`.
 */
export function mayHaveOpened(state: Arriving, noted: boolean): boolean {
  return !state.guarded || noted;
}

/** What an undo found (`mayHaveOpened`); one cut short before it looked may have been written on. */
export function mayBeWrittenOn(state: Arriving): boolean {
  return state.written !== false;
}

/**
 * What keeps a first mate from starting on the data folder a move is placed
 * in or taken back from: `held` is a file the undo waits for, and `damaged`
 * the mark itself, without which no undo can go on.
 */
export type StartHold =
  | { doing: "placing" }
  | { doing: "undoing"; held?: string; damaged?: string };

/** The arrive in `dir` as a start finds it: null once settled, `open` while it starts its own first mate. */
async function standing(dir: string): Promise<StartHold | "open" | null> {
  if (await pathExists(join(dir, ARRIVED_FILE))) return null;
  const file = join(dir, ARRIVING_FILE);
  let state: Arriving | null;
  try {
    state = marked(await readFile(file, "utf8"));
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === "ENOENT") return null;
    // What keeps this start from reading it keeps an undo from it too.
    return { doing: "undoing", held: file };
  }
  // A mark that cannot be read is still a mark: no record opens over a move that may be half back.
  if (!state) return { doing: "undoing", damaged: file };
  if (state.undoing) return { doing: "undoing", ...(state.held ? { held: state.held } : {}) };
  return state.starting ? "open" : { doing: "placing" };
}

/**
 * The move or takeover that keeps a first mate from starting on the data
 * folder `homeData` now, or null. One that is starting its own first mate
 * here keeps none: whichever start opens the record is that first mate.
 */
export async function arrivingHere(homeData: string): Promise<StartHold | null> {
  for (const dir of moveDirs(join(homeData, "work"))) {
    const now = await standing(dir);
    if (now && now !== "open") return now;
  }
  return null;
}

/**
 * Asked by every start before it opens the record in `homeData`: notes that
 * a first mate opens what a move placed, and answers what keeps it from
 * doing so, or null when it may. The note is written before the move is read
 * again, and an undo writes `undoing` before it looks for the note, so
 * whichever comes second sees the other: an undo never clears a record a
 * first mate opened as if nobody had.
 */
export async function openArriving(homeData: string): Promise<StartHold | null> {
  for (const dir of moveDirs(join(homeData, "work"))) {
    if ((await standing(dir)) !== "open") continue;
    try {
      writePrivate(join(dir, OPENED_FILE), "{}\n");
    } catch (caught) {
      // The undo finished and took the folder meanwhile.
      if ((caught as NodeJS.ErrnoException).code === "ENOENT") return { doing: "undoing" };
      throw caught;
    }
    // Undone between the two reads: what the start read before this is no longer so.
    if ((await standing(dir)) === null && !(await pathExists(join(dir, ARRIVED_FILE))))
      return { doing: "undoing" };
  }
  return arrivingHere(homeData);
}
