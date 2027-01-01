import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { writtenFor } from "../devices/identity";
import { cp, mkdir, pathExists, readdir, rename, rm } from "../plainFs";
import { unused } from "./handOverJournal";
import { MADE_SINCE_DIR, MOVED_AWAY_DIR } from "./record";

/** Where a project folder goes aside when it did not land in the data folder. */
const PROJECTS_DIR = "projects";

/** Moves `from`, whole, to `to`, a path not there yet; across disks it goes only once it is copied whole. */
async function moveWhole(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  try {
    await rename(from, to);
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "EXDEV") throw caught;
    const partial = `${to}.partial`;
    await rm(partial, { recursive: true, force: true });
    await cp(from, partial, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    await rename(partial, to);
    await rm(from, { recursive: true, force: true });
  }
}

/** Moves what stands at `from` under `made-since`, at `at` or the next name free there. */
async function setAside(homeData: string, move: string, from: string, at: string): Promise<void> {
  if (!(await pathExists(from))) return;
  await moveWhole(from, unused(join(homeData, MOVED_AWAY_DIR, move, MADE_SINCE_DIR, at)));
}

/**
 * Sets a project folder the move made here aside with the record its first
 * mate wrote in: at its place under the data folder, else beside the others.
 */
export function setProjectAside(homeData: string, move: string, project: string): Promise<void> {
  const inside = relative(homeData, project);
  const at =
    inside && !inside.startsWith("..") && !isAbsolute(inside)
      ? inside
      : join(PROJECTS_DIR, basename(project));
  return setAside(homeData, move, project, at);
}

/** Sets a file the move placed outside the data folder aside, at its place in the record. */
export function setFileAside(
  homeData: string,
  move: string,
  path: string,
  landing: string,
): Promise<void> {
  return setAside(homeData, move, landing, join(...path.split("/")));
}

/**
 * Clears what a stop in the middle of a write left beside the files at
 * `paths`, in the record's own form, which a move or its undo writes one by
 * one (`writePrivate`): aside where a first mate may have been the writer.
 */
export async function clearCutWrites(
  homeData: string,
  move: string,
  paths: readonly string[],
  written: boolean,
): Promise<void> {
  for (const path of paths) {
    const at = join(homeData, ...path.split("/"));
    if (!(await pathExists(dirname(at)))) continue;
    for (const name of await readdir(dirname(at))) {
      const made = join(dirname(at), name);
      if (!writtenFor(at, made)) continue;
      if (written) await setAside(homeData, move, made, relative(homeData, made));
      else await rm(made, { force: true });
    }
  }
}
