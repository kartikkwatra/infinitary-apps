import { dirname, join } from "node:path";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import { JoinedHome } from "../devices/joinedHome";
import { pathExists, readdir, readFile, rm, rmdir } from "../plainFs";
import { bringKeptFiles, KEPT_FILES_DIR } from "../tasks/keptFilesFolder";
import { arriveNeeds, arriveUnderWay } from "./arriving";
import { HandOverJournal, handOverStepSchema, undoHandOver } from "./handOverJournal";
import { JOINING_FILE } from "./joinHere";
import { leftRecordFor } from "./leavingSignIns";
import { pendingNeeds } from "./pendingMove";
import { firstMateLivesIn, HOME_MOVING, MOVED_AWAY_DIR } from "./record";

/**
 * The computer a first mate leaves keeps the working files the person chose
 * to keep there (docs/task-retention.md, "Keeping working files longer"):
 * once the first mate moved away or stepped down, its own Kept working files
 * folder in the main data folder, which a move never carries
 * (`RECORD_ROOTS`), and any an earlier version's hand-over set aside under
 * `moved-away/<move>/work/`, come into the work folder's, the one
 * `KeptFilesStore` lists there. The home then lists them in Settings, ends
 * them at the chosen time and removes them with Remove and Purge task data,
 * as any kept on a computer that runs work (`KeptFilesElsewhere`).
 *
 * It is `bringKeptAside` the other way, beside `takeSignInsLeftHere`: started
 * at the work run's start under its folder's lock, in the background, only
 * for the home this work runs for, and only once no move or join can still
 * put a first mate's record back here. Every write to the work's own folder
 * runs in one turn of the event loop (`bringKeptFiles`), as `KeptFilesStore`'s
 * other writers need. A failed step takes the whole of it back from its
 * journal, so the next start tries again.
 */

/** The work folder's journal of a bring not settled yet, every step noted before it is made. */
export const KEPT_FILES_LEFT_FILE = "taking-kept-files.json";

/** Where the spent indexes and what an undo found made again go, under the move's own folder of `moved-away/`. */
export const KEPT_LEFT_HERE_DIR = "kept-files-left";

const journalSchema = z.object({ steps: z.array(handOverStepSchema) });
type Step = z.infer<typeof handOverStepSchema>;

export type KeptFilesLeftTaken =
  /** Nothing to bring: a first mate lives here or may return, none left, or the work runs for another home. */
  | { kind: "none" }
  /** `folders` task folders came, from the main folder and from the earlier hand-overs `from` names. */
  | { kind: "taken"; folders: number; from: string[] }
  /** A bring failed and was taken back; the files stay where they were. */
  | { kind: "undone"; error: string }
  /** A step of an earlier bring could not be taken back yet; nothing else is tried until it is. */
  | { kind: "held" };

export type TakeKeptFilesOptions = {
  /** The work folder; the main data folder is the one it sits in. */
  workDir: string;
  /** The key of the home the work runs for (`DeviceGrant.homeKey`). */
  homeKey: string;
  log: (line: string) => void;
  /** Lets a test stop the bring at any step. */
  beforeStep?: ConstructorParameters<typeof HandOverJournal>[3];
};

const holdsAny = (dir: string): Promise<boolean> =>
  readdir(dir).then(
    (found) => found.length > 0,
    () => false,
  );

/**
 * Whether a first mate's record may still come back to this computer and
 * look for its files where they are: a move whose destination has not
 * answered, or an arrive not finished.
 */
async function mayStillReturn(homeData: string, workDir: string, move: string): Promise<boolean> {
  return pendingNeeds(join(homeData, HOME_MOVING), move) || (await arriveNeeds(workDir, move));
}

/**
 * The earlier hand-overs under `moved-away/` whose set-aside work folder
 * still holds kept files and served the home `homeKey`, as its own
 * `home.json` says; one served another home stays for its own removal.
 */
async function setAsideFor(
  homeData: string,
  workDir: string,
  homeKey: string,
  /** Also those a first mate's record may still come back for. */
  returning = false,
): Promise<string[]> {
  const found: string[] = [];
  for (const move of await readdir(join(homeData, MOVED_AWAY_DIR)).catch(() => [])) {
    const work = join(homeData, MOVED_AWAY_DIR, move, "work");
    if (!(await holdsAny(join(work, KEPT_FILES_DIR)))) continue;
    if (!returning && (await mayStillReturn(homeData, workDir, move))) continue;
    if (new JoinedHome(work, () => {}).read()?.grant.homeKey === homeKey) found.push(move);
  }
  return found;
}

/**
 * Whether the work half of the computer a first mate left may still need
 * `move`'s set-aside folder: a bring not settled yet, whose undo puts files
 * back there; kept files of this home that hand-over set aside and that have
 * not come yet; or `move`'s record is the one that says whose the kept files
 * left in the main folder are, and they have not come yet.
 */
export async function keptFilesNeed(
  workDir: string,
  move: string,
  homeKey: string | null,
): Promise<boolean> {
  if (await pathExists(join(workDir, KEPT_FILES_LEFT_FILE))) return true;
  const homeData = dirname(workDir);
  if (homeKey === null || firstMateLivesIn(homeData)) return false;
  if ((await setAsideFor(homeData, workDir, homeKey, true)).includes(move)) return true;
  return (
    (await holdsAny(join(homeData, KEPT_FILES_DIR))) && leftRecordFor(homeData, homeKey) === move
  );
}

/** Deletes `dir`, then each folder above it up to `top`, while each is empty, which `rmdir` refuses otherwise. */
async function dropEmptied(dir: string, top: string): Promise<void> {
  for (let at = dir; ; at = dirname(at)) {
    const went = await rmdir(at).then(
      () => true,
      () => false,
    );
    if (!went || at === top) return;
  }
}

/**
 * Brings the kept files a first mate left on this computer into the work
 * folder's Kept working files folder. Takes back first what an earlier bring
 * cut short left. Answers what happened; never throws for a bring, and never
 * reads a kept file: only the folders' indexes and entries.
 */
export async function takeKeptFilesLeftHere(
  options: TakeKeptFilesOptions,
): Promise<KeptFilesLeftTaken> {
  const { workDir, homeKey, log } = options;
  const homeData = dirname(workDir);
  const file = join(workDir, KEPT_FILES_LEFT_FILE);
  const save = (steps: readonly Step[]) => writePrivate(file, `${JSON.stringify({ steps })}\n`);
  const journalText = await readFile(file, "utf8").catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT") return null;
    throw caught;
  });
  if (journalText !== null) {
    let steps: Step[];
    try {
      steps = journalSchema.parse(JSON.parse(journalText)).steps;
    } catch (error) {
      // i18n-exempt: a line of the work log, never shown
      log(`the journal of an earlier kept files bring does not read; it stays: ${String(error)}`);
      return { kind: "held" };
    }
    const left = undoHandOver(steps, join(workDir, "kept-files-made-since"), log);
    if (left.length) {
      save(left);
      return { kind: "held" };
    }
    await rm(file, { force: true });
  }
  // A first mate lives here, or is arriving or joining: the kept files here are its own.
  if (
    firstMateLivesIn(homeData) ||
    arriveUnderWay(workDir) ||
    (await pathExists(join(homeData, JOINING_FILE)))
  )
    return { kind: "none" };
  const main = join(homeData, KEPT_FILES_DIR);
  const move = leftRecordFor(homeData, homeKey);
  const fromMain =
    move !== null && (await holdsAny(main)) && !(await mayStillReturn(homeData, workDir, move));
  const earlier = await setAsideFor(homeData, workDir, homeKey);
  if (!fromMain && earlier.length === 0) return { kind: "none" };
  const spentIn = (at: string) => join(homeData, MOVED_AWAY_DIR, at, KEPT_LEFT_HERE_DIR);
  // The undo's own place: the move whose record says these files are this home's, or the first earlier hand-over.
  const aside = spentIn(fromMain && move ? move : (earlier[0] as string));
  const journal = new HandOverJournal([], save, join(aside, "made-since"), options.beforeStep);
  const to = join(workDir, KEPT_FILES_DIR);
  const sources = [
    ...(fromMain && move ? [{ from: main, spent: join(spentIn(move), "main") }] : []),
    ...earlier.map((at) => ({
      from: join(homeData, MOVED_AWAY_DIR, at, "work", KEPT_FILES_DIR),
      spent: join(spentIn(at), "work"),
    })),
  ];
  // The bring and its undo await nothing, so no other writer of `to` runs between their steps.
  let folders = 0;
  try {
    for (const { from, spent } of sources) folders += bringKeptFiles(from, to, spent, journal);
  } catch (error) {
    // i18n-exempt: a line of the work log, never shown
    log(`could not bring the kept files a first mate left; taking it back: ${String(error)}`);
    const left = undoHandOver(journal.steps, join(aside, "made-since"), log);
    if (left.length) {
      save(left);
      return { kind: "held" };
    }
    await rm(file, { force: true });
    return { kind: "undone", error: String(error) };
  }
  await rm(file, { force: true });
  // The spent indexes listed only what came, and an emptied folder would list nothing.
  for (const { from, spent } of sources) {
    await rm(spent, { recursive: true, force: true });
    await dropEmptied(dirname(spent), dirname(dirname(spent)));
    await dropEmptied(from, from === main ? from : dirname(dirname(from)));
  }
  // i18n-exempt: a line of the work log, never shown
  log(`brought ${folders} kept folder(s) a first mate left here`);
  return { kind: "taken", folders, from: earlier };
}
