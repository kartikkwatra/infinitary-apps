import { createHash } from "node:crypto";
import { readFile, readlink, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { type LoadDemand, loadDemandSchema } from "@shared/load";
import { z } from "zod";
import { hostPlatform } from "../platform";
import { round } from "./loadOrder";

/** What earlier runs of each command used sits beside the line's saved holds. */
export const RECORDS_FILE = "records.json";
/** The runs a command's record keeps, newest last: a command that shrank stops reserving for its old size. */
export const RECORD_RUNS = 10;
/** The commands kept, least recently run dropping first, so one-off commands cannot grow the file for good. */
export const RECORD_COMMANDS = 1000;
/**
 * Whole runs a record needs before it lowers a request. One run that failed at
 * once, such as on a compile error, used far less than the command needs.
 */
export const LOWERING_RUNS = 2;
/** The margin over a record: a tenth, and never under these. */
const MARGIN_SHARE = 0.1;
const MARGIN_BYTES = 256 * 1024 ** 2;
const MARGIN_CPU = 0.25;

const usedSchema = loadDemandSchema.extend({
  /** Its readings missed part of it (cancelled, or the app restarted), so it can raise a request, never lower one. */
  part: z.literal(true).optional(),
});
export type Used = z.infer<typeof usedSchema>;
const recordsSchema = z.array(z.tuple([z.string(), z.array(usedSchema)]));

/** Memory with the margin kept over what a run used. */
export function withMargin(bytes: number): number {
  return Math.ceil(bytes + Math.max(MARGIN_BYTES, bytes * MARGIN_SHARE));
}

/**
 * What earlier runs of the same command used, by a digest that names no
 * command (`commandOf`). Saving is best-effort, like the journal: without a
 * record a run reserves what it asks for.
 */
export class RunRecords {
  private readonly records = new Map<string, Used[]>();
  /** Settles once what earlier runs saved is read, so a claim after a restart finds it. */
  readonly loaded: Promise<void>;
  /** One save at a time, after the load: two would share one temporary file. */
  private saved: Promise<void>;

  constructor(private readonly file: string) {
    this.loaded = this.load();
    this.saved = this.loaded;
  }

  /** What to reserve for a run of this command that asks for `demand`. */
  reserve(command: string | undefined, demand: LoadDemand): LoadDemand {
    const runs = (command && this.records.get(command)) || [];
    if (!runs.length) return demand;
    const lowers = runs.filter((run) => !run.part).length >= LOWERING_RUNS;
    const cpu = Math.max(...runs.map((run) => run.cpu));
    const memoryBytes = withMargin(Math.max(...runs.map((run) => run.memoryBytes)));
    return {
      // Never raised: too few processors only slows a run, while a raised request waits at the
      // front for processors that are rarely free together. Replaying a recorded day, raising
      // tripled the minutes waited and lowering halved them (INA-42).
      cpu: lowers
        ? Math.min(demand.cpu, round(cpu + Math.max(MARGIN_CPU, cpu * MARGIN_SHARE)))
        : demand.cpu,
      memoryBytes: lowers ? memoryBytes : Math.max(demand.memoryBytes, memoryBytes),
    };
  }

  add(command: string, used: Used): void {
    this.append(command, [used]);
    this.saved = this.saved.then(() => this.save());
  }

  private append(command: string, used: Used[]): void {
    const runs = [...(this.records.get(command) ?? []), ...used].slice(-RECORD_RUNS);
    this.records.delete(command);
    this.records.set(command, runs);
    for (const oldest of this.records.keys()) {
      if (this.records.size <= RECORD_COMMANDS) break;
      this.records.delete(oldest);
    }
  }

  private async save(): Promise<void> {
    try {
      const temporary = `${this.file}.new`;
      await writeFile(temporary, JSON.stringify([...this.records]), { mode: 0o600 });
      await rename(temporary, this.file);
    } catch {
      // Kept in memory; the next run that ends saves it again.
    }
  }

  private async load(): Promise<void> {
    try {
      const saved = recordsSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
      // Runs that ended during the read are the newest.
      const since = [...this.records];
      this.records.clear();
      for (const [command, runs] of [...saved, ...since]) this.append(command, runs);
    } catch {
      // No record yet, or an unreadable one: runs reserve what they ask for.
    }
  }
}

/**
 * A digest of the command a waiting wrapper will run: its program and
 * arguments, its folder within the working copy, and the project, so the same
 * command in another task's working copy of that project reads the same. Linux
 * only: elsewhere a program's arguments take a process listing to read, so runs
 * there have no record and reserve what they ask for.
 */
export async function commandOf(
  pid: number,
  platform = hostPlatform(),
): Promise<string | undefined> {
  if (platform !== "linux") return undefined;
  try {
    const words = (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0").slice(0, -1);
    const from = words.indexOf("--") + 1;
    if (from === 0 || from === words.length) return undefined;
    const folder = await readlink(`/proc/${pid}/cwd`);
    const { top, project } = await workingCopy(folder);
    const command = words.slice(from).map((word) => word.replaceAll(top, "."));
    return createHash("sha256")
      .update(JSON.stringify([project, relative(top, folder), command]))
      .digest("hex");
  } catch {
    return undefined;
  }
}

/** The working copy around a folder, and the repository its git worktrees share. */
async function workingCopy(folder: string): Promise<{ top: string; project: string }> {
  for (let top = folder; ; top = dirname(top)) {
    const git = join(top, ".git");
    const found = await stat(git).catch(() => undefined);
    if (found?.isDirectory()) return { top, project: git };
    if (found) {
      const linked = (await readFile(git, "utf8")).replace(/^gitdir:/, "").trim();
      return { top, project: resolve(top, linked).replace(/\/worktrees\/[^/]+$/, "") };
    }
    if (dirname(top) === top) return { top: folder, project: folder };
  }
}
