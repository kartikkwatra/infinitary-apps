import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stopLabelSchema, taskKeepSchema } from "@shared/leftoverPrograms";
import { z } from "zod";

/**
 * The stops and keeps a task registered on a home that a computer took over
 * from (docs/leftover-programs.md, "A takeover"), set aside in the task's
 * folder of the new home's record: their commands were written for the old
 * home, so nothing here runs them. The old home runs them itself if it
 * returns, from its own record (`takeStopsLeftHere`). Until then the task's
 * close here names each stop as not run and decides each keep as a job on
 * the old home (`LeftoverPrograms`).
 */
export const STOPS_LEFT_WITH_FILE = "stops-left-with.json";

const leftWithSchema = z.object({
  /** The old home's way back on this home's device list; null for an old home that kept none. */
  computer: z.string().min(1).max(128).nullable(),
  /** The old home's own name, as the close names it. */
  name: z.string().min(1).max(160),
  /** Each stop's label only: its command never runs here. */
  stops: z.array(stopLabelSchema),
  keeps: z.array(taskKeepSchema.omit({ cwd: true, at: true })),
});
export type StopsLeftWith = z.infer<typeof leftWithSchema>;

/** One entry per old home, as a home that took over from a home that took over keeps both. */
const stopsLeftWithFileSchema = z.object({
  version: z.literal(1),
  homes: z.array(leftWithSchema),
});

export function stopsLeftWithFile(taskFolder: string): string {
  return join(taskFolder, STOPS_LEFT_WITH_FILE);
}

/** What the task's folder sets aside for each old home; none with no file or an unreadable one. */
export async function readStopsLeftWith(taskFolder: string): Promise<StopsLeftWith[]> {
  try {
    const parsed = stopsLeftWithFileSchema.safeParse(
      JSON.parse(await readFile(stopsLeftWithFile(taskFolder), "utf8")),
    );
    return parsed.success ? parsed.data.homes : [];
  } catch {
    return [];
  }
}

/** The file's text for these entries. */
export function stopsLeftWithText(homes: readonly StopsLeftWith[]): string {
  return `${JSON.stringify({ version: 1, homes })}\n`;
}

/**
 * Takes what the task's folder sets aside off it: all of it once its close
 * here named it, or what it sets aside for `computer` once that old home
 * closed the task there itself, which ran those stops there
 * (`PlacedCloses.closeThere`).
 */
export async function dropStopsLeftWith(taskFolder: string, computer?: string): Promise<void> {
  const file = stopsLeftWithFile(taskFolder);
  if (computer === undefined) {
    await rm(file, { force: true });
    return;
  }
  const homes = await readStopsLeftWith(taskFolder);
  const left = homes.filter((home) => home.computer !== computer);
  if (left.length === homes.length) return;
  if (left.length === 0) await rm(file, { force: true });
  else await writeStopsLeftWith(taskFolder, left);
}

/** Writes the file whole, readable only by the user, as the task's stops file is. */
export async function writeStopsLeftWith(
  taskFolder: string,
  homes: readonly StopsLeftWith[],
): Promise<void> {
  const file = stopsLeftWithFile(taskFolder);
  const next = `${file}.next`;
  await writeFile(next, stopsLeftWithText(homes), { mode: 0o600 });
  await chmod(next, 0o600);
  await rename(next, file);
}
