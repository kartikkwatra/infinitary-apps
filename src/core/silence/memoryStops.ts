import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type MemoryStopped, memoryStoppedSchema } from "@shared/memoryStopped";
import { z } from "zod";
import { writePrivate } from "../devices/identity";

/**
 * The crew's programs the hard memory limit stopped that no crewmate has
 * heard of yet (docs/run.md, "The hard memory limit"), beside the guard's
 * other record. The guard alone writes it, so a server that stalls or ends
 * between a stop and its telling still tells it, or the next one does.
 */
export const MEMORY_STOPS_FILE = "memory-stops.json";

const fileSchema = z.object({ version: z.literal(1), untold: z.array(memoryStoppedSchema) });

export class MemoryStopsFile {
  /** Whether the file is behind what is kept here, as when the disk is full. */
  private behind = false;

  private constructor(
    private readonly path: string,
    private kept: readonly MemoryStopped[],
    /** False where the file is another version's, which is never written over. */
    private readonly ours: boolean,
  ) {}

  static async open(dataDir: string): Promise<MemoryStopsFile> {
    const path = join(dataDir, MEMORY_STOPS_FILE);
    let value: unknown;
    try {
      value = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      const readable = (error as NodeJS.ErrnoException).code;
      return new MemoryStopsFile(path, [], readable === undefined || readable === "ENOENT");
    }
    const read = fileSchema.safeParse(value);
    const version = (value as { version?: unknown } | null)?.version;
    return new MemoryStopsFile(
      path,
      read.success ? read.data.untold : [],
      read.success || version === undefined || version === 1,
    );
  }

  get untold(): readonly MemoryStopped[] {
    return this.kept;
  }

  add(stop: MemoryStopped): void {
    this.keep([...this.kept, stop]);
  }

  told(id: string): void {
    this.keep(this.kept.filter((stop) => stop.id !== id));
  }

  /** Writes what a failed write left out. */
  catchUp(): void {
    if (this.behind) this.keep(this.kept);
  }

  private keep(untold: readonly MemoryStopped[]): void {
    this.kept = untold;
    if (!this.ours) return;
    try {
      writePrivate(this.path, `${JSON.stringify({ version: 1, untold })}\n`);
      this.behind = false;
    } catch {
      this.behind = true;
    }
  }
}
