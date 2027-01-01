/**
 * A cross-process lock file: created exclusively, holding the owner's pid.
 * A lock whose owner is gone is taken over, so a killed run never wedges
 * the next one.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export async function withLock<T>(path: string, work: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  while (!taken(path)) await sleep(250);
  try {
    return await work();
  } finally {
    rmSync(path, { force: true });
  }
}

/** `withLock` for a caller that cannot wait on a promise: it holds its whole process still until the lock is free. */
export function withLockSync<T>(path: string, work: () => T): T {
  const still = new Int32Array(new SharedArrayBuffer(4));
  while (!taken(path)) Atomics.wait(still, 0, 0, 250);
  try {
    return work();
  } finally {
    rmSync(path, { force: true });
  }
}

/** Takes the lock when nobody holds it; one whose owner is gone is removed for the next try. */
function taken(path: string): boolean {
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    if (!ownerAlive(path)) rmSync(path, { force: true });
    return false;
  }
}

function ownerAlive(path: string): boolean {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    return true;
  }
  // Empty: the owner created the file and has not written its pid yet.
  if (text === "") return true;
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
