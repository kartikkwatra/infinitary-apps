import { mkdirSync, mkdtempSync, rmdirSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { removeFolder } from "../tests/helpers/removeFolder.ts";

export const RUNS_DIR_NAME = "infinitary-runs";
export const STOP_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

export function makeRunScratch(kind: string, runsDir = join(tmpdir(), RUNS_DIR_NAME)): string {
  for (let tries = 1; ; tries++) {
    try {
      mkdirSync(runsDir, { recursive: true });
      return mkdtempSync(join(runsDir, `${kind}-${process.pid}-`));
    } catch (error) {
      // A run closing the last root can remove the shared directory between these calls.
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== "ENOENT" && code !== "EINVAL") || tries === 100) throw error;
    }
  }
}

export function removeRunScratch(dir: string): void {
  removeFolder(dir);
  try {
    rmdirSync(dirname(dir));
  } catch {
    // Another run has a root here, or the parent is already gone.
  }
}

/** A sync child must finish before cleanup can touch its working directory. */
export function withCommandScratch<T>(kind: string, work: (dir: string) => T): T {
  const dir = makeRunScratch(kind);
  const deferStop = (signal: NodeJS.Signals) => {
    process.exitCode ||= 128 + constants.signals[signal];
  };
  for (const signal of STOP_SIGNALS) process.on(signal, deferStop);
  try {
    return work(dir);
  } finally {
    try {
      removeRunScratch(dir);
    } finally {
      // A signal received during a synchronous child is dispatched only after this stack unwinds.
      setImmediate(() => setImmediate(() => {
        for (const signal of STOP_SIGNALS) process.off(signal, deferStop);
      }));
    }
  }
}
