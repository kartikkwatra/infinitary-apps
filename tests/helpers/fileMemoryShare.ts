import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { afterAll, expect } from "vitest";

// Linux alone lets a process start its peak afresh; elsewhere a peak is the worker's whole life's,
// so it may be an earlier file's.
const PEAK_RESET = "/proc/self/clear_refs";
const MIB = 1024 ** 2;

/** The most resident memory this worker held at once since its peak was last reset, in bytes. */
function peakBytes(): number {
  const line = /^VmHWM:\s+(\d+) kB$/m.exec(readFileSync("/proc/self/status", "utf8"));
  if (!line) throw new Error("Linux named no peak memory in /proc/self/status.");
  return Number(line[1]) * 1024;
}

/**
 * Called by a setup file, before the test file loads: fails the file, by name, when it made its
 * worker hold more than `share` bytes over what the worker held as the file began.
 */
export function holdFileToShare(share: number): void {
  if (!existsSync(PEAK_RESET)) return;
  // 5 resets the peak to what the process holds now (Linux's proc_pid_clear_refs).
  writeFileSync(PEAK_RESET, "5");
  const began = peakBytes();
  afterAll(() => {
    const held = peakBytes() - began;
    if (held <= share) return;
    const file = relative(process.cwd(), expect.getState().testPath ?? "");
    throw new Error(
      `${file} held ${Math.round(held / MIB)} MiB of memory at its peak, past the ${Math.round(share / MIB)} MiB one unit test file may hold (docs/test-cohorts/long-tests-close-databases.md).`,
    );
  });
}
