import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Said, said } from "@shared/i18n/said";
import Database from "better-sqlite3";
import { z } from "zod";
import { staysWithComputer } from "../homeMove/record";
import { moveLeftoverNotes } from "../storage/taskEventStore";
import { KEPT_JOBS_FILE, keptJobsText, readKeptJobs, withComputer } from "../tasks/keptJobs";
import {
  readStopsLeftWith,
  STOPS_LEFT_WITH_FILE,
  type StopsLeftWith,
  writeStopsLeftWith,
} from "../tasks/stopsLeftWith";
import { readStops, STOPS_FILE_NAME } from "../tasks/taskStops";

/**
 * What a takeover makes of the old home's kept jobs and of the stops its
 * tasks registered there (docs/leftover-programs.md, "A takeover"), on the
 * files laid out from the copy before they arrive, as a move's stop names
 * them (`KeptJobs.leave`, `takeStopsLeftHere`): each job the old home ran
 * itself is named under its way back, the computer it returns as, and each
 * task's stops and keeps are set aside for it, since their commands were
 * written for it. What its closes could not stop stays its own too: each
 * task's `leftovers.json` stays out of the record, which the old home's
 * own record keeps for its work when it returns, and the close reports are
 * named under its way back. This computer's own jobs become its own in the
 * arrive's hand-over (`handOverKeptJobs`).
 */

/** The record's path of the kept jobs a takeover could name under no computer, which Activity says once. */
export const KEPT_LEFT_OUT = "kept/left-out.json";
const KEPT_JOBS_PATH = `kept/${KEPT_JOBS_FILE}`;

const leftOutSchema = z.object({
  version: z.literal(1),
  /** The old home's own name. */
  from: z.string().min(1).max(160),
  labels: z.array(z.string().min(1).max(120)).min(1),
});

export type OldHome = {
  /** Its way back on the copy's device list; null for an old home that kept none. */
  computer: string | null;
  name: string;
};

/**
 * Names the old home's jobs and sets its tasks' stops aside in the laid-out
 * files at `files`, whose record paths are `paths`; answers the paths that
 * are there now.
 */
export async function takeOverKept(
  files: string,
  paths: readonly string[],
  oldHome: OldHome,
): Promise<string[]> {
  const at = (path: string) => join(files, ...path.split("/"));
  const next = new Set(paths);
  if (next.has(KEPT_JOBS_PATH)) {
    const left = await nameJobs(at(KEPT_JOBS_PATH), oldHome);
    if (left.length) {
      await writeFile(
        at(KEPT_LEFT_OUT),
        `${JSON.stringify({ version: 1, from: oldHome.name, labels: left })}\n`,
        { mode: 0o600 },
      );
      next.add(KEPT_LEFT_OUT);
    }
  }
  for (const path of paths) {
    if (!staysWithComputer(path)) continue;
    const parts = path.split("/");
    if (parts[2] === STOPS_FILE_NAME) {
      await setStopsAside(dirname(at(path)), oldHome);
      next.add(`crewmates/${parts[1]}/${STOPS_LEFT_WITH_FILE}`);
    }
    await rm(at(path), { force: true });
    next.delete(path);
  }
  if (next.has(RECORD_DATABASE)) nameReports(at(RECORD_DATABASE), oldHome);
  return [...next];
}

const RECORD_DATABASE = "firstmate.db";

/**
 * The old home's unresolved close reports, the record's null, go under its
 * way back, whose own record keeps their leftovers; with none they leave
 * the notices, as its jobs leave the list.
 */
function nameReports(file: string, oldHome: OldHome): void {
  const db = new Database(file, { fileMustExist: true });
  try {
    // A record with no events yet holds no report to name.
    const events = db
      // i18n-exempt: SQL, never shown to a person
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_events'")
      .get();
    if (events) moveLeftoverNotes(db, null, oldHome.computer ?? "resolved");
  } finally {
    db.close();
  }
}

/**
 * The old home's own jobs, the record's null, go under its way back. With
 * none they cannot be reached or removed from here, so they leave the list,
 * and their labels are answered for Activity to name.
 */
async function nameJobs(file: string, oldHome: OldHome): Promise<string[]> {
  const jobs = readKeptJobs(file);
  const own = jobs.filter((job) => job.computer === null);
  if (!own.length) return [];
  const { computer } = oldHome;
  const named = computer
    ? withComputer(jobs, null, computer)
    : jobs.filter((job) => job.computer !== null);
  await writeFile(file, keptJobsText(named), { mode: 0o600 });
  return computer ? [] : own.map((job) => job.label);
}

async function setStopsAside(folder: string, oldHome: OldHome): Promise<void> {
  const file = readStops(folder);
  const entry: StopsLeftWith = {
    computer: oldHome.computer,
    name: oldHome.name.slice(0, 160),
    stops: file.stops.map((stop) => stop.label),
    keeps: (file.keeps ?? []).map(({ cwd: _cwd, at: _at, ...keep }) => keep),
  };
  if (!entry.stops.length && !entry.keeps.length) return;
  await writeStopsLeftWith(folder, [...(await readStopsLeftWith(folder)), entry]);
}

/**
 * Activity's line for the kept jobs the takeover that made this home left
 * off its list, once at the first start; null with none to say.
 */
export async function keptLeftOutToTell(userData: string): Promise<Said | null> {
  const file = join(userData, ...KEPT_LEFT_OUT.split("/"));
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const parsed = leftOutSchema.safeParse(safeJson(text));
  if (!parsed.success) {
    await rm(file, { force: true });
    return null;
  }
  const { from, labels } = parsed.data;
  return said("devicesTakeOverKeptLeftOut", {
    from,
    jobs: labels.map((label) => `"${label}"`).join(", "),
  });
}

/** Activity said it. */
export function forgetKeptLeftOut(userData: string): Promise<void> {
  return rm(join(userData, ...KEPT_LEFT_OUT.split("/")), { force: true });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
