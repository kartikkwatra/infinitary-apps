import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { Worker } from "node:worker_threads";
import { HANDOVER_FILE_NAME, type HandoverFile } from "@shared/work";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { FOLDER_READ_LIMIT_MS } from "../workspace/heldReads";

/**
 * Files one task hands another (INF-992, direction B): a crewmate names
 * files in its report, the host keeps verified copies, and the first mate's
 * steer delivers them into the waiting task's hand-over folder. A handed
 * file may hold secrets, so nothing here reads its content into a string,
 * logs it or names more than its kept name, size and sha256. Every copy is
 * 0600 in a 0700 folder. A task's kept files stay past its close, so a
 * steer after it still hands them, and go with its other leftover files a
 * week on (`closedTaskFiles.ts`); a delivered copy goes with the receiving
 * task's temporary folder at its close.
 */

/** The folder a task's reported files are kept in, beside its other folders. */
export const HANDOVER_OUT_DIR_NAME = "handover-out";
/** The folder inside a task's temporary folder that handed files arrive in. */
export const HANDOVER_IN_DIR_NAME = "handover";
/** The largest file a task hands on: the source-file order's own bound. */
export const HANDOVER_FILE_BYTES = 1024 * 1024 * 1024;

/** The sha256 of a file, read in a stream so its content is never held whole. */
export function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * A kept file's name: its sha256's first sixteen digits, then its own name
 * reduced to letters, digits, `_` and `-`, with one extension (`bin` when
 * it has none), so two files of one name never collide and the name passes
 * every order that carries it.
 */
export function handoverFileName(original: string, sha256: string): string {
  const name = basename(original);
  const ext =
    extname(name)
      .slice(1)
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 16) || "bin";
  const stem =
    (extname(name) ? name.slice(0, -extname(name).length) : name)
      .replace(/[^A-Za-z0-9_-]/g, "_")
      .slice(0, 100) || "file";
  return `${sha256.slice(0, 16)}-${stem}.${ext}`;
}

/** A verified copy: copied, made 0600 and checked against the size and sha256 it must have. */
async function copyVerified(from: string, to: string, size: number, sha256: string): Promise<void> {
  const part = `${to}.part`;
  await copyFile(from, part);
  await chmod(part, 0o600);
  if ((await stat(part)).size !== size || (await sha256OfFile(part)) !== sha256) {
    await rm(part, { force: true });
    throw new Error("A handed file changed while it was copied; report it again.");
  }
  await rename(part, to);
}

/** What the thread reads and writes at a time. */
const CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * The keep, as plain JavaScript a worker thread evaluates, like the
 * transcript copy thread (`storage/sessionCopyThread.ts`). It calls the
 * file system directly, never through Node's shared pool of four threads,
 * so a file the system holds - macOS asking on its own screen whether the
 * app may open it, a network volume that stopped answering - holds this
 * thread alone and no other file read in the app.
 *
 * `moved[0]` counts each call that returned and `moved[1]` names the path
 * in hand, so the main thread can tell a held file from a slow one.
 * The source is read twice from one descriptor, once for its sha256 and
 * once into the copy, and the copy is read back; a file that changed
 * between them is refused. Copies are written as `<part>-<n>.part` in `dir`
 * and named by the main thread, which owns the naming rule.
 */
const CORE = `
function keepFiles(fs, crypto, joined, paths, dir, part, maxBytes, chunkBytes, moved) {
  const buffer = Buffer.alloc(chunkBytes);
  function step() {
    Atomics.add(moved, 0, 1);
  }
  function digest(fd) {
    const hash = crypto.createHash("sha256");
    for (let at = 0; ; ) {
      const count = fs.readSync(fd, buffer, 0, chunkBytes, at);
      step();
      if (count === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
      at += count;
    }
  }
  function copy(from, to) {
    for (let at = 0; ; ) {
      const count = fs.readSync(from, buffer, 0, chunkBytes, at);
      step();
      if (count === 0) return;
      for (let written = 0; written < count; )
        written += fs.writeSync(to, buffer, written, count - written, at + written);
      step();
      at += count;
    }
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kept = [];
  for (let index = 0; index < paths.length; index++) {
    const path = paths[index];
    Atomics.store(moved, 1, index);
    let real;
    try {
      real = fs.realpathSync(path);
    } catch {
      throw new Error("There is no file at " + path + " to hand on.");
    }
    step();
    const info = fs.statSync(real);
    step();
    if (!info.isFile()) throw new Error(path + " is not a file; hand on files, never a folder.");
    if (info.size === 0) throw new Error(path + " is empty, so there is nothing to hand on.");
    if (info.size > maxBytes)
      throw new Error(path + " is larger than 1 GB, the most one handed file may be.");
    const source = fs.openSync(real, "r");
    step();
    try {
      const sha256 = digest(source);
      const to = joined(dir, part + "-" + index + ".part");
      const target = fs.openSync(to, "w+", 0o600);
      step();
      try {
        copy(source, target);
        fs.fchmodSync(target, 0o600);
        const size = fs.fstatSync(target).size;
        if (size !== info.size || digest(target) !== sha256) {
          fs.rmSync(to, { force: true });
          throw new Error("A handed file changed while it was copied; report it again.");
        }
      } finally {
        fs.closeSync(target);
      }
      kept.push({ path, part: to, size: info.size, sha256 });
    } finally {
      fs.closeSync(source);
    }
    step();
  }
  return kept;
}
`;

const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require(workerData.fs);
const crypto = require("node:crypto");
const { join } = require("node:path");
parentPort.on("message", (w) => {
  try {
    parentPort.postMessage({
      kept: keepFiles(fs, crypto, join, w.paths, w.dir, w.part, w.maxBytes, w.chunkBytes, w.moved),
    });
  } catch (error) {
    for (let index = 0; index < w.paths.length; index++)
      fs.rmSync(join(w.dir, w.part + "-" + index + ".part"), { force: true });
    parentPort.postMessage({ error: error && error.message ? error.message : String(error) });
  }
});
`;

type KeptPart = { path: string; part: string; size: number; sha256: string };

/** What a crewmate is told when a file it names stopped answering, served in English like every tool answer. */
export function heldFileWords(
  path: string,
  ms: number = FOLDER_READ_LIMIT_MS,
  platform: NodeJS.Platform = hostPlatform(),
): string {
  const seconds = ms / 1000;
  // i18n-exempt: a tool answer served to a crewmate, not shown to a person
  const held = `Reading ${path} stopped for ${seconds} seconds, so no file was handed on: the system is holding it.`;
  if (platform !== "darwin")
    // i18n-exempt: a tool answer served to a crewmate, not shown to a person
    return `${held} Report it again once the disk answers, or report without it.`;
  return [
    held,
    // i18n-exempt: a tool answer served to a crewmate, not shown to a person
    "macOS may be asking on this Mac's own screen whether Infinitary may open it, and the read waits until someone answers there.",
    // i18n-exempt: a tool answer served to a crewmate, not shown to a person
    "Report it again once it is answered, or report without it.",
  ].join(" ");
}

export type KeepHandoverOptions = {
  /** How long the keep may go without one file call returning before it gives up. */
  stallMs?: number;
  /** The file system module the thread calls; a test names a stand-in that holds a file. */
  fs?: string;
  /** What the thread reads at a time; a test makes it shorter than its files. */
  chunkBytes?: number;
};

/**
 * A thread whose last keep finished, by the file system module it calls,
 * so a run of reports does not start a thread for each. One that was held
 * is never kept here: it is ended, and a later keep starts another.
 */
const idleThreads = new Map<string, Worker>();

function keepThread(fsModule: string): Worker {
  const idle = idleThreads.get(fsModule);
  if (idle) {
    idleThreads.delete(fsModule);
    idle.removeAllListeners("exit");
    idle.ref();
    return idle;
  }
  return new Worker(`${CORE}\n${THREAD}`, {
    eval: true,
    env: hostEnv(),
    workerData: { fs: fsModule },
  });
}

/** Keep a thread for the next keep, or end it when one already waits. */
function rest(fsModule: string, thread: Worker): void {
  if (idleThreads.has(fsModule)) {
    void thread.terminate();
    return;
  }
  idleThreads.set(fsModule, thread);
  thread.once("exit", () => {
    if (idleThreads.get(fsModule) === thread) idleThreads.delete(fsModule);
  });
  // An idle thread keeps no process alive, as no pending file read would.
  thread.unref();
}

/** The keep on a thread of its own, given up when no file call returns for `stallMs`. */
function keepOnThread(
  paths: readonly string[],
  dir: string,
  options: KeepHandoverOptions,
): Promise<KeptPart[]> {
  const stallMs = options.stallMs ?? FOLDER_READ_LIMIT_MS;
  const fsModule = options.fs ?? "node:fs";
  const moved = new Int32Array(new SharedArrayBuffer(8));
  const part = `.keep-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const thread = keepThread(fsModule);
    let seen = 0;
    let since = performance.now();
    let settled = false;
    const onError = (error: Error) => settle(() => reject(error));
    const onExit = () =>
      // i18n-exempt: a tool answer served to a crewmate, not shown to a person
      settle(() => reject(new Error("The thread keeping the handed files stopped; report again.")));
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      thread.off("error", onError);
      thread.off("exit", onExit);
      finish();
    };
    const watch = setInterval(
      () => {
        const count = Atomics.load(moved, 0);
        if (count !== seen) {
          seen = count;
          since = performance.now();
          return;
        }
        if (performance.now() - since < stallMs) return;
        const held = paths[Atomics.load(moved, 1)] ?? dir;
        settle(() => {
          thread.removeAllListeners("message");
          void thread.terminate();
          const removeParts = () =>
            Promise.all(
              paths.map((_, index) => rm(join(dir, `${part}-${index}.part`), { force: true })),
            );
          // The copies go before the refusal, and again once the thread ends: a thread held
          // in a system call stops only when the call returns, and may never.
          thread.once("exit", () => void removeParts());
          void removeParts().finally(() => reject(new Error(heldFileWords(held, stallMs))));
        });
      },
      Math.max(10, stallMs / 8),
    );
    thread.once("message", (answer: { kept?: KeptPart[]; error?: string }) =>
      settle(() => {
        rest(fsModule, thread);
        if (answer.error === undefined) resolve(answer.kept ?? []);
        else reject(new Error(answer.error));
      }),
    );
    thread.once("error", onError);
    thread.once("exit", onExit);
    thread.postMessage({
      paths,
      dir,
      part,
      maxBytes: HANDOVER_FILE_BYTES,
      chunkBytes: options.chunkBytes ?? CHUNK_BYTES,
      moved,
    });
  });
}

/**
 * Keeps verified copies of the files a crewmate's report names, in `dir`
 * on the computer it runs on. Each must be an absolute path to a regular,
 * non-empty file of at most 1 GB; a refusal names the path, never content.
 * The keep gives up when no file call returns for the hold limit, which
 * bounds a file the system holds and lets a slow one that keeps moving
 * finish however long it takes.
 */
export async function keepHandoverFiles(
  paths: readonly string[],
  dir: string,
  options: KeepHandoverOptions = {},
): Promise<HandoverFile[]> {
  for (const path of paths)
    if (!isAbsolute(path)) throw new Error(`Hand on files by absolute path: ${path} is not one.`);
  const parts = await keepOnThread(paths, dir, options);
  const kept: HandoverFile[] = [];
  for (const { path, part, size, sha256 } of parts) {
    const file = handoverFileName(path, sha256);
    await rename(part, join(dir, file));
    kept.push({ file, size, sha256 });
  }
  return kept;
}

/** Each file a report declared is kept in `dir` as it was declared, or this throws. */
export async function verifyHandoverFiles(
  dir: string,
  files: readonly HandoverFile[],
): Promise<void> {
  for (const declared of files) {
    if (!HANDOVER_FILE_NAME.test(declared.file))
      throw new Error("That handed file's name is not one the app keeps.");
    const file = join(dir, declared.file);
    const info = await stat(file).catch(() => undefined);
    if (
      !info?.isFile() ||
      info.size !== declared.size ||
      (await sha256OfFile(file)) !== declared.sha256
    )
      throw new Error(`${declared.file} did not arrive whole; report it again.`);
  }
}

export async function keptHandoverFiles(
  dir: string,
): Promise<{ file: string; path: string; size: number }[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: { file: string; path: string; size: number }[] = [];
  for (const file of names.filter((name) => HANDOVER_FILE_NAME.test(name)).sort()) {
    const path = join(dir, file);
    const info = await stat(path).catch(() => undefined);
    if (info?.isFile()) files.push({ file, path, size: info.size });
  }
  return files;
}

/**
 * Delivers a kept file into a task's hand-over folder on this computer and answers its path,
 * its copy verified against `sha256`, or against the file's digest as read now when none is given.
 */
export async function deliverHandoverFile(
  from: string,
  dir: string,
  file: string,
  sha256?: string,
): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await stat(from);
  const to = join(dir, file);
  await copyVerified(from, to, info.size, sha256 ?? (await sha256OfFile(from)));
  return to;
}
