import type * as NodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/**
 * One call to the disk by its own name, with the paths it names. `flushed`,
 * of a rename, says whether the file's bytes were on the drive before it: one
 * whose were not can be empty in its new place after a power cut.
 */
export type FileStep = { call: string; path: string; to?: string; flushed?: boolean };

/** A test's look at each call before it is made: a throw stands in for the system refusing it. */
export type FileWatch = {
  /** Before a call that changes the disk. */
  change?: (step: FileStep) => void;
  /** Before and after a call that answers with a promise, changing or reading; a wait holds its caller. */
  hold?: (step: FileStep, when: "before" | "after") => Promise<void>;
};

const CHANGES = [
  "appendFile",
  "chmod",
  "copyFile",
  "cp",
  "mkdir",
  "rename",
  "rm",
  "rmdir",
  "truncate",
  "unlink",
  "writeFile",
] as const;
const READS = ["lstat", "readFile"] as const;
const TWO_PATHS = new Set<string>(["copyFile", "cp", "rename"]);

/**
 * Puts itself between the code a test imports and Node's own `fs`, so a test
 * sees every change that code makes to the disk, in order, and can copy the
 * disk between two of them, refuse one or hold one. Made in `vi.hoisted`, since
 * a module may take a call out of `fs` as it loads. `src/core/plainFs.ts` does,
 * and the shared setup files load it before any test file, so the test also
 * has it loaded anew:
 *
 * ```ts
 * const files = await vi.hoisted(async () =>
 *   (await import("../../../tests/helpers/fileSteps")).fileSteps(),
 * );
 * vi.mock("../plainFs", () => files.plainFs());
 * ```
 *
 * What a program the code starts, or SQLite, writes is not seen. The wrapped
 * calls stay for the worker's life, so the file needs a worker of its own.
 */
export function fileSteps() {
  const fs = process.getBuiltinModule("node:fs") as typeof NodeFs;
  let watch: FileWatch | null = null;
  const onDrive = new Set<string>();
  const fileOf = (at: NodeFs.Stats) => `${at.dev}:${at.ino}`;
  const stepOf = (call: string, args: unknown[]): FileStep => {
    const path = String(args[0]);
    const from = call === "rename" ? fs.lstatSync(path, { throwIfNoEntry: false }) : undefined;
    return {
      call,
      path,
      ...(TWO_PATHS.has(call) ? { to: String(args[1]) } : {}),
      // Forgotten once it is moved: the drive gives a removed file's number to a later one.
      ...(from ? { flushed: onDrive.delete(fileOf(from)) } : {}),
    };
  };
  type Call = (...args: unknown[]) => unknown;
  const plain = fs as unknown as Record<string, Call>;
  const flush = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    flush(fd);
    onDrive.add(fileOf(fs.fstatSync(fd)));
  };
  const promised = fs.promises as unknown as Record<string, Call>;
  for (const call of CHANGES) {
    const own = plain[`${call}Sync`] as Call;
    plain[`${call}Sync`] = (...args) => {
      watch?.change?.(stepOf(call, args));
      return own.apply(fs, args);
    };
  }
  for (const call of [...CHANGES, ...READS]) {
    const own = promised[call] as Call;
    promised[call] = async (...args) => {
      const step = stepOf(call, args);
      await watch?.hold?.(step, "before");
      if (!READS.some((read) => read === call)) watch?.change?.(step);
      try {
        return await own.apply(fs.promises, args);
      } finally {
        await watch?.hold?.(step, "after");
      }
    };
  }
  syncBuiltinESMExports();
  return {
    /** `src/core/plainFs.ts` loaded once more: its query makes it a module of its own, which takes the calls above. */
    plainFs: () => {
      const anew = "../../src/core/plainFs?watched";
      return import(/* @vite-ignore */ anew) as Promise<typeof import("../../src/core/plainFs")>;
    },
    /** Runs `body` with `each` looking at every call it makes. */
    async watching<T>(each: FileWatch, body: () => Promise<T>): Promise<T> {
      watch = each;
      try {
        return await body();
      } finally {
        watch = null;
      }
    },
    /** Looks at nothing `body` does, such as a copy the test makes of the disk between two calls. */
    unseen<T>(body: () => T): T {
      const kept = watch;
      watch = null;
      try {
        return body();
      } finally {
        watch = kept;
      }
    },
  };
}
