import childProcess from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { Worker } from "node:worker_threads";
import { closeKoffi, KOFFI_GATE_SOURCE, newKoffiGate } from "./freeze/koffiGate";
import { koffiEntry } from "./koffiEntry";
import { hostPlatform } from "./platform";

/**
 * On Linux, a program the app starts holds only its standard streams and the
 * descriptors its start names (docs/architecture.md section 17).
 *
 * Node opens its own descriptors so that a started program lets go of them,
 * but Chromium, in the same process, does not, and there Node closes nothing
 * else in the program. So right before each start every descriptor above 2 is
 * marked to close as a program takes over. A start that names a descriptor
 * still hands it on: libuv unmarks what it was given, in the program alone.
 * A Mac and Windows hand on only what is named by themselves.
 *
 * The mark is made in Node's own start, which every way of starting a program
 * goes through, so a library's starts are covered as the app's own are. Each
 * thread has its own copy of Node's modules, so a thread that starts programs
 * takes the rule for itself (`descriptorsForThread`). Only a descriptor
 * another thread opens in the moment between the mark and the start can miss
 * it.
 */

type NodeStarts = Pick<
  typeof childProcess,
  "ChildProcess" | "execFileSync" | "execSync" | "spawnSync"
>;
type Koffi = typeof import("koffi");

/**
 * `descriptorMarker(koffi)` answers the marking. `beforeEachStart(starts,
 * mark)` has every start of that thread's `node:child_process` run it first,
 * until it once fails: a system that refuses it still starts programs, and
 * the log says so once for each thread.
 */
// i18n-exempt: code the programs' thread runs too, never shown to a person
const SOURCE = String.raw`
function descriptorMarker(koffi) {
  const F_GETFD = 1, F_SETFD = 2, FD_CLOEXEC = 1, CLOSE_RANGE_CLOEXEC = 4;
  const libc = koffi.load("libc.so.6");
  const fcntl = libc.func("int fcntl(int fd, int command, ...)");
  let closeRange;
  // Not in a libc before 2.34; a kernel before 5.11 has no such flag and refuses the call.
  try { closeRange = libc.func("int close_range(unsigned int first, unsigned int last, int flags)"); } catch {}
  const { readdirSync } = require("node:fs");
  return () => {
    if (closeRange && closeRange(3, 0xffffffff, CLOSE_RANGE_CLOEXEC) === 0) return;
    closeRange = undefined;
    for (const name of readdirSync("/proc/self/fd")) {
      const fd = Number(name);
      if (fd < 3) continue;
      const flags = fcntl(fd, F_GETFD);
      if (flags >= 0 && !(flags & FD_CLOEXEC)) fcntl(fd, F_SETFD, "int", flags | FD_CLOEXEC);
    }
  };
}
function beforeEachStart(starts, marking) {
  let refused = false;
  const mark = () => {
    if (refused) return;
    try {
      marking();
    } catch (error) {
      refused = true;
      console.warn("[program-descriptors] off: " + error.message);
    }
  };
  const starting = starts.ChildProcess.prototype.spawn;
  starts.ChildProcess.prototype.spawn = function (options) {
    mark();
    return starting.call(this, options);
  };
  // Node's waiting starts never make a ChildProcess.
  for (const name of ["spawnSync", "execSync", "execFileSync"]) {
    const start = starts[name];
    starts[name] = function (...words) {
      mark();
      return start.apply(this, words);
    };
  }
}
`;

// i18n-exempt: code, which no person reads
const { beforeEachStart, ...source } = new Function(
  "require",
  `${SOURCE}\nreturn { descriptorMarker, beforeEachStart };`,
)(createRequire(import.meta.url)) as {
  descriptorMarker: (koffi: Koffi) => () => void;
  beforeEachStart: (starts: NodeStarts, mark: () => void) => void;
};

/** Marks every descriptor of this process above 2, through this koffi. */
export const { descriptorMarker } = source;

let on = false;

/**
 * Has every program this process starts from here on hold only what its start
 * names. Costs nothing before the first start, which loads koffi.
 */
export function giveProgramsOnlyTheirDescriptors(): void {
  if (hostPlatform() !== "linux" || on) return;
  on = true;
  let mark: (() => void) | undefined;
  beforeEachStart(childProcess, () => {
    mark ??= descriptorMarker(createRequire(import.meta.url)("koffi") as Koffi);
    mark();
  });
  // Reaches the modules that already imported a waiting start by its name.
  syncBuiltinESMExports();
}

/**
 * The same rule for a thread that starts programs: run in the thread before
 * its own code, with `descriptorsForThread()` as its `workerData.descriptors`.
 */
// i18n-exempt: the thread's own source, which no person reads
export const THREAD_DESCRIPTORS_SOURCE = `
${KOFFI_GATE_SOURCE}
${SOURCE}
{
  const given = require("node:worker_threads").workerData?.descriptors;
  if (given) {
    let mark;
    beforeEachStart(require("node:child_process"), () =>
      insideKoffi(given.koffiGate, () => {
        mark = mark || descriptorMarker(require(given.koffiPath));
        mark();
      }),
    );
  }
}
`;

export type ThreadDescriptors = { koffiPath: string; koffiGate: Int32Array };

/** What such a thread is handed; undefined where the rule is not on. */
export function descriptorsForThread(): ThreadDescriptors | undefined {
  const koffiPath = on ? koffiEntry() : undefined;
  return koffiPath === undefined ? undefined : { koffiPath, koffiGate: newKoffiGate() };
}

/** The most the process's end waits for the thread to leave koffi, whose calls here take microseconds. */
const KOFFI_LEAVE_WAIT_MS = 1_000;

/** Holds the process's end until `thread` is out of koffi, where ending it would abort the process. */
export function endAfterKoffi(thread: Worker, given: ThreadDescriptors | undefined): void {
  if (!given) return;
  const leave = () => void closeKoffi(given.koffiGate, KOFFI_LEAVE_WAIT_MS);
  process.on("exit", leave);
  thread.once("exit", () => process.off("exit", leave));
}
