import { join, sep } from "node:path";
import type { SkippedProjectFile } from "@shared/skippedProjectFiles";
import { folderRead } from "../workspace/folderReads";
import type { InsideEntry, InsideFile, InsideFolder } from "../workspace/folderReadsHere";
import { FOLDER_READ_LIMIT_MS, HELD, ReadLimit, sharedRead } from "../workspace/heldReads";

export type { InsideEntry, InsideFile, InsideFolder };

/**
 * Reads of a working copy that stay inside it: every link of a path is
 * followed first, and a path whose real location is outside is never opened.
 * A file's text comes from the very file that was checked (`openFound`), so
 * a link put in its place after the check is refused too.
 */

/** The text of the file at `path` (absolute, or relative to `root`), undefined when none reads there. */
export function insideFile(root: string, path: string): Promise<InsideFile> {
  return folderRead("inside-file", root, path);
}

/** The folder at `path` by name order, each link in it followed; undefined when none lists there. */
export function insideFolder(root: string, path: string): Promise<InsideFolder> {
  return folderRead("inside-folder", root, path);
}

/**
 * How long one set of reads of a working copy may take together. An open
 * with the global instructions and skills on reads two sets: the names of
 * the project's skills, then its files.
 */
export const INSIDE_READS_LIMIT_MS = 10_000;

export type InsideLimits = { eachMs?: number; allMs?: number };

/**
 * One set of reads of a working copy, one at a time off the main
 * thread, each within the folder read limit (docs/macos-privacy.md) and all
 * of them within `INSIDE_READS_LIMIT_MS`, since links that stay inside can
 * lead to more folders than the project holds. A read still held at either
 * limit ends them: every later one would hold another of the pool's four
 * threads. `skipped` lists what was left out, and why.
 */
export class InsideReads {
  readonly skipped: SkippedProjectFile[] = [];
  private ended = false;
  private readonly eachMs: number;
  private readonly until: number;

  constructor(
    private readonly root: string,
    { eachMs = FOLDER_READ_LIMIT_MS, allMs = INSIDE_READS_LIMIT_MS }: InsideLimits = {},
  ) {
    this.eachMs = eachMs;
    this.until = performance.now() + allMs;
  }

  /** Whether a read was held, so what these reads found is only part of what is there. */
  get held(): boolean {
    return this.ended;
  }

  async file(path: string): Promise<{ text: string } | undefined> {
    return this.kept(path, await this.within(path, "file", () => insideFile(this.root, path)));
  }

  async folder(path: string): Promise<{ real: string; entries: InsideEntry[] } | undefined> {
    return this.kept(path, await this.within(path, "folder", () => insideFolder(this.root, path)));
  }

  leaveOut(path: string, why: SkippedProjectFile["why"] = "outside"): void {
    this.skipped.push({ path: path.split(sep).join("/"), why });
  }

  private kept<T extends object>(path: string, read: T | "outside" | undefined): T | undefined {
    if (read !== "outside") return read;
    this.leaveOut(path);
    return undefined;
  }

  private async within<T>(
    path: string,
    kind: "file" | "folder",
    read: () => Promise<T>,
  ): Promise<T | undefined> {
    if (this.ended) return undefined;
    const left = this.until - performance.now();
    if (left > 0) {
      const limit = new ReadLimit(Math.min(this.eachMs, left));
      try {
        const got = await limit.within(sharedRead(`inside-${kind}:${join(this.root, path)}`, read));
        if (got !== HELD) return got;
      } finally {
        limit.clear();
      }
    }
    this.ended = true;
    this.leaveOut(path, "held");
    return undefined;
  }
}
