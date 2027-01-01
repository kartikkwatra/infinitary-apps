import type { FileHandle } from "node:fs/promises";
import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { SecretUseFailure } from "@shared/secretUseFailure";

/**
 * How much of a failed run's error output Infinitary reads to work out its
 * reason (docs/secrets.md, "Why a run failed"): the last 64 KB, where a
 * program's final error is.
 */
export const FAILURE_TAIL_BYTES = 64 * 1024;

/**
 * The first lines Infinitary's own task command launchers print when the
 * shell they run in has no channel to its task (each `infinitary-<tool>-axi`
 * in `resources/axi-bin`, and on Windows its `.cmd` file, which prints the
 * Git Bash line), each followed by the line `code: NO_CHANNEL`. A
 * protected run never has that channel, so a script inside it that calls one
 * prints them.
 */
// i18n-exempt: the launcher's own lines, matched in a run's output, never shown
export const NO_CHANNEL_LEADS = [
  "error: this shell has no channel to an Infinitary task, so ",
  "error: this shell has no Git Bash configured, so ",
] as const;
// i18n-exempt: the launcher's own line, matched in a run's output, never shown
export const NO_CHANNEL_CODE = "code: NO_CHANNEL";

/** The system error codes a failed start keeps; any other is `other`. */
export type StartCode = Extract<SecretUseFailure, { reason: "not-started" }>["code"];
const START_CODES: ReadonlySet<string> = new Set<StartCode>(["ENOENT", "EACCES", "ENOEXEC"]);

/** A failed start's code from a closed set, never the system's message. */
export function startCode(error: unknown): StartCode {
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return START_CODES.has(code) ? (code as StartCode) : "other";
}

/**
 * What a run's own private folder holds, by the paths the run was started
 * with: the folders its program and interpreter were copied into, and each
 * file argument's read-only copy. All are Infinitary's own random paths.
 */
export type RunCopies = {
  /** `inputs/program` and `inputs/interpreter` under the run's folder, for those that ran from a copy. */
  slotFolders: string[];
  /** Each file argument's read-only copy. */
  inputs: string[];
  /** Every copy the run started with, program and interpreter too: names that may hold spaces. */
  copies: string[];
};

/** Characters that end a path a program names in an error line after the run's known folder. */
const PATH_END = /[\s'"`:,()[\]{}<>]/;

/**
 * The paths under one of `folders` that `tail` names: each known folder
 * found in the text, then one of the run's own `copies` whole, since their
 * names may hold a space, or else the name after it up to a character no
 * error line leaves inside a path. Only names inside that folder count.
 */
function namedInside(tail: string, folders: string[], copies: string[]): string[] {
  const found: string[] = [];
  for (const folder of folders) {
    const lead = folder.endsWith(sep) ? folder : `${folder}${sep}`;
    let at = tail.indexOf(lead);
    while (at !== -1) {
      // A copy counts only where its name ends: deploy.conf is not the copy deploy.
      const copy = copies.find(
        (path) =>
          tail.startsWith(path, at) &&
          (at + path.length === tail.length || PATH_END.test(tail.charAt(at + path.length))),
      );
      if (copy) {
        found.push(copy);
        at = tail.indexOf(lead, at + copy.length);
        continue;
      }
      const rest = tail.slice(at + lead.length);
      const end = rest.search(PATH_END);
      const name = end === -1 ? rest : rest.slice(0, end);
      if (name.length > 0) {
        const path = resolve(folder, name);
        const inside = relative(folder, path);
        if (inside && !inside.startsWith("..") && !isAbsolute(inside)) found.push(path);
      }
      at = tail.indexOf(lead, at + lead.length);
    }
  }
  return found;
}

/** Whether the launcher's no-channel lead line is followed at once by its code line. */
function noChannel(tail: string): boolean {
  const lines = tail.split(/\r?\n/);
  return lines.some(
    (line, index) =>
      NO_CHANNEL_LEADS.some((lead) => line.startsWith(lead)) &&
      lines[index + 1]?.trimEnd() === NO_CHANNEL_CODE,
  );
}

/**
 * The reason a run that ended failed, in this order of precedence: a
 * signal; the launcher's no-channel lines; a missing file the error output
 * names beside a private copy, of the program, interpreter or a file argument
 * such as `/bin/sh script.sh`'s script; exit 126 naming a file argument's read-only
 * copy; the private copy itself. `tails` are the ends of the run's error
 * output and its standard output, read only here and never kept; standard
 * output counts only for the no-channel lines, which the launcher prints
 * there. `exists` says whether a path is in the run's folder now, before its
 * removal. A run that exited 0, or whose output names none of these, has no
 * reason.
 */
export async function failureOf(
  ended: { exitCode: number } | { signal: string },
  tails: { errors: string; output: string },
  copies: RunCopies,
  exists: (path: string) => Promise<boolean>,
): Promise<SecretUseFailure | undefined> {
  if ("signal" in ended) {
    if (!/^SIG[A-Z0-9]{2,12}$/.test(ended.signal)) return undefined;
    return { reason: "signal", signal: ended.signal };
  }
  if (ended.exitCode === 0) return undefined;
  if (noChannel(tails.errors) || noChannel(tails.output)) return { reason: "task-command" };
  const tail = tails.errors;
  const beside = namedInside(
    tail,
    [...copies.slotFolders, ...copies.inputs.map(dirname)],
    copies.copies,
  );
  for (const path of beside) if (!(await exists(path))) return { reason: "missing-beside" };
  // Only the program's or interpreter's copy: a shell names its script, a
  // file argument, in every error, which would say this of every failure.
  const named = namedInside(tail, copies.slotFolders, copies.copies);
  if (ended.exitCode === 126 && copies.inputs.some((input) => tail.includes(input)))
    return { reason: "read-only-copy" };
  if (named.length > 0) return { reason: "names-copy" };
  return undefined;
}

/** dyld's own line for a library it could not load, before it aborts the process. */
// i18n-exempt: the system loader's line, matched in a run's output, never shown
const DYLD_LIBRARY_LINE = /^dyld(\[\d+\])?: Library not loaded: /m;

/**
 * Whether a run ended as dyld ends one that cannot load a library: SIGABRT,
 * with the loader's line in its error output. A fact beside the closed reason
 * rather than a member of it, since a view on an older build refuses a member
 * it does not know. A program can print the line itself, so the use stays
 * unknown.
 */
export function libraryNotLoaded(signal: string, errors: string): boolean {
  return signal === "SIGABRT" && DYLD_LIBRARY_LINE.test(errors);
}

/** The last `FAILURE_TAIL_BYTES` of the output the run wrote through `handle`. */
export async function errorTail(handle: FileHandle): Promise<string> {
  const { size } = await handle.stat();
  const length = Math.min(size, FAILURE_TAIL_BYTES);
  if (length === 0) return "";
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, size - length);
  return buffer.subarray(0, bytesRead).toString("utf8");
}

/** Whether a path is there, as itself: a link counts, and is never followed. */
export async function presentHere(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}
