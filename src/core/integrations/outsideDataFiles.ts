import {
  existsSync,
  lstatSync,
  readdirSync,
  renameSync,
  type Stats,
  statSync,
  utimesSync,
} from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  CALL_HINTS,
  FENCE_HINT,
  type LegacyCalls,
  type Scrubbed,
  type ScrubRule,
  scrubJsonLineSteps,
  scrubText,
  scrubValue,
} from "../storage/outsideDataScrub";

/**
 * The files a saved conversation is kept in, and replacing what is due in
 * them (INF-952, INF-1094; docs/task-retention.md, "Words from outside"):
 * the pass on the home (`SavedOutsideData`) and a computer that runs work,
 * for the conversations it holds (`SessionHost`), read and write them the
 * same way.
 */

/** The text files a saved conversation is kept in; anything else (a picture) has no words to find. */
const TEXT_FILES = new Set([".jsonl", ".json", ".txt", ".md", ".log"]);

/** The Claude client's session id, as the app's copies are named (`SessionRecordStore`). */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * One kind's words due in a pass, as plain data a computer that runs work
 * can be sent: everything its label fenced and read by `until` goes, and
 * `note` stands where it was.
 */
export type DueKind = { label: string; until: number; note: string };

/** The rule a pass replaces by: a span is due once its kind's `until` is past its read time. */
export function dueRule(kinds: readonly DueKind[]): ScrubRule {
  const byLabel = new Map(kinds.map((kind) => [kind.label, kind]));
  return {
    due: (label, at) => {
      const until = byLabel.get(label)?.until;
      return until !== undefined && at <= until;
    },
    note: (label) => byLabel.get(label)?.note ?? label,
    labels: [...byLabel.keys()],
  };
}

/**
 * A crewmate's saved conversation: its record folder, the record its
 * session names when that lies outside it, and the Claude client's own
 * files for each Claude session the folder holds a copy of, where that
 * computer keeps a Claude client's files.
 */
export function conversationFiles(
  conversation: { dir: string; token?: string },
  claude: ClaudeFiles | undefined,
): string[] {
  const { dir, token } = conversation;
  const files = textFilesUnder(dir);
  if (token?.endsWith(".jsonl") && !files.includes(token) && isFile(token)) files.push(token);
  if (!claude) return files;
  const ids = new Set(sessionIdsIn(dir));
  if (token && SESSION_ID.test(token)) ids.add(token);
  for (const id of ids) files.push(...claude.filesOf(id));
  return files;
}

/**
 * Where the Claude client keeps a session: its transcript, and the folder
 * beside it with the outputs too long for the transcript and its helpers'
 * own transcripts. Each Claude account may keep its sessions in a folder of
 * its own, and a conversation moved between accounts leaves a copy in each,
 * so every folder is searched and every copy found. A pass lists the
 * client's folders once, a folder at a time with the main thread let go
 * between reads, rather than searching them for each session: they run to
 * thousands of project folders, and a first mate keeps a hundred sessions.
 */
export class ClaudeFiles {
  private constructor(private readonly index: ReadonlyMap<string, readonly string[]>) {}

  static async list(configDirs: readonly string[]): Promise<ClaudeFiles> {
    const index = new Map<string, string[]>();
    for (const configDir of configDirs) {
      const projects = join(configDir, "projects");
      for (const dir of await entriesAt(projects)) {
        for (const name of await entriesAt(join(projects, dir))) {
          if (!name.endsWith(".jsonl")) continue;
          const id = name.slice(0, -".jsonl".length);
          index.set(id, [...(index.get(id) ?? []), join(projects, dir, name)]);
        }
      }
    }
    return new ClaudeFiles(index);
  }

  filesOf(sessionId: string): string[] {
    return (this.index.get(sessionId) ?? []).flatMap((transcript) => [
      transcript,
      ...textFilesUnder(join(dirname(transcript), sessionId)),
    ]);
  }
}

async function entriesAt(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** Every text file under a folder, never following a link. */
export function textFilesUnder(dir: string): string[] {
  const files: string[] = [];
  const walk = (at: string) => {
    for (const name of entriesOf(at)) {
      const path = join(at, name);
      let kind: ReturnType<typeof lstatSync>;
      try {
        kind = lstatSync(path);
      } catch {
        continue;
      }
      if (kind.isDirectory()) walk(path);
      else if (kind.isFile() && TEXT_FILES.has(extname(name))) files.push(path);
    }
  };
  if (existsSync(dir)) walk(dir);
  return files;
}

/** The Claude session ids the app holds copies of in a record folder. */
export function sessionIdsIn(dir: string): string[] {
  return entriesOf(dir)
    .filter((name) => name.endsWith(".jsonl") && !name.endsWith(".served.jsonl"))
    .map((name) => basename(name, ".jsonl"))
    .filter((id) => SESSION_ID.test(id) && !id.includes("_"));
}

/** A saved text file other than a JSONL record, with its due words replaced. */
function scrubFile(file: string, bytes: Buffer, rule: ScrubRule, at: number): Scrubbed<string> {
  const content = bytes.toString("utf8");
  if (extname(file) === ".json") {
    try {
      const done = scrubValue(JSON.parse(content), rule, at);
      return done.replaced
        ? { value: JSON.stringify(done.value), replaced: done.replaced }
        : { value: content, replaced: 0 };
    } catch {
      // Not JSON after all: its text, as written.
    }
  }
  return scrubText(content, rule, at);
}

/**
 * A saved JSONL record with its due words replaced, a step at a time with
 * the main thread's other work let in between steps: a pass reads every
 * conversation, and the first mate's run to tens of megabytes.
 */
async function scrubLetting(
  bytes: Buffer,
  rule: ScrubRule,
  legacy: readonly LegacyCalls[],
  at: number,
): Promise<Scrubbed<Buffer>> {
  const steps = scrubJsonLineSteps(bytes, rule, { at, legacy });
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    await nextTurn();
  }
}

/**
 * How much of what a pass would write it keeps for the rewrite, over the
 * files of one conversation it found something due in before letting it
 * go: two of a first mate's largest conversations. A delete can find every
 * file due at once, and the app's memory holds only so many.
 */
const KEPT_WRITES_MAX_BYTES = 128 * 1024 * 1024;

/** What a pass may still keep of what it would write, for one conversation's files. */
export type KeptWrites = { bytes: number };

export function keptWrites(): KeptWrites {
  return { bytes: KEPT_WRITES_MAX_BYTES };
}

/**
 * A file a pass found something due in: what it would be written as, when
 * the pass could keep it, and its size and change time when read. `writeDue`
 * writes what was kept only while the file is still that size and time.
 */
export type DueFile = {
  file: string;
  written?: Buffer | string;
  replaced: number;
  size: number;
  mtimeMs: number;
};

/**
 * What is due in a file, read without changing it; undefined when nothing
 * is. What it would write is kept while `kept` has room for it.
 */
export async function dueIn(
  file: string,
  rule: ScrubRule,
  legacy: readonly LegacyCalls[],
  since: number | undefined,
  kept?: KeptWrites,
): Promise<DueFile | undefined> {
  let facts: Awaited<ReturnType<typeof stat>>;
  try {
    facts = await stat(file);
  } catch {
    return undefined;
  }
  if (since !== undefined && facts.mtimeMs < since) return undefined;
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return undefined;
  }
  let done: Scrubbed<Buffer | string>;
  if (extname(file) === ".jsonl") done = await scrubLetting(bytes, rule, legacy, facts.mtimeMs);
  else {
    const hinted =
      bytes.includes(FENCE_HINT) ||
      (legacy.length > 0 && CALL_HINTS.some((hint) => bytes.includes(hint)));
    if (!hinted) return undefined;
    done = scrubFile(file, bytes, rule, facts.mtimeMs);
  }
  if (done.replaced === 0) return undefined;
  const due: DueFile = { file, replaced: done.replaced, size: facts.size, mtimeMs: facts.mtimeMs };
  const size = typeof done.value === "string" ? Buffer.byteLength(done.value) : done.value.length;
  if (kept && size <= kept.bytes) {
    kept.bytes -= size;
    due.written = done.value;
  }
  return due;
}

/**
 * Write a file again with what is due replaced, keeping its mode and its
 * times. Answers how many it replaced; throws when the file was written
 * again each time its replacement was, so its caller asks again later.
 */
export async function rewrite(
  file: string,
  rule: ScrubRule,
  legacy: readonly LegacyCalls[],
): Promise<number> {
  const found = await dueIn(file, rule, legacy, undefined, keptWhole());
  if (!found) return 0;
  const done = await writeDue([found], rule, legacy);
  if (!done.finished)
    throw new Error(`${basename(file)} was written again each time its due words were`);
  return done.replaced;
}

/** Room for a file's whole result: what reads it this way holds one file's at a time. */
function keptWhole(): KeptWrites {
  return { bytes: Number.POSITIVE_INFINITY };
}

/**
 * What writing a conversation's due files came to: how many it replaced and
 * in which files, and whether it finished them, which it has not when a
 * turn held the conversation at the check (`writeDue`'s `held`) or a file
 * was written again each time its replacement was.
 */
export type DueWritten = { replaced: number; changed: string[]; finished: boolean };

/** How many times a file written while its replacement was is read and written again in one pass. */
const WRITE_ROUNDS = 3;

/**
 * Write the files `dueIn` found something due in with it replaced, keeping
 * their mode and their times. Each replacement is written beside its file
 * first, with the main thread let go between writes: as `dueIn` kept it
 * while the file is still the size and change time it was read at, and
 * otherwise read and replaced again. Then `held` is asked, and from it to
 * the last rename only each file's size and change time are read and the
 * files renamed into place, so no turn opens one between the check and its
 * rename. A file written since its replacement was read is left as it is
 * and read again, so nothing a writer added is lost.
 */
export async function writeDue(
  due: readonly DueFile[],
  rule: ScrubRule,
  legacy: readonly LegacyCalls[],
  held: () => boolean = () => false,
): Promise<DueWritten> {
  const done: DueWritten = { replaced: 0, changed: [], finished: false };
  // A file listed twice, as when two login folders name one folder, has one replacement beside it.
  const once = new Map(due.map((read) => [read.file, read]));
  let pending: { file: string; read?: DueFile }[] = [...once].map(([file, read]) => ({
    file,
    read,
  }));
  for (let round = 0; round < WRITE_ROUNDS && pending.length > 0; round += 1) {
    const staged: Staged[] = [];
    const again: string[] = [];
    try {
      for (const { file, read } of pending) {
        const next = await stage(file, read, rule, legacy);
        if (next) staged.push(next);
      }
      // From here to the last rename nothing yields, so no turn opens these files between them.
      if (held()) return done;
      for (const next of staged) {
        const placed = place(next);
        if (placed === undefined) again.push(next.file);
        else if (placed > 0) {
          done.replaced += placed;
          done.changed.push(next.file);
        }
      }
    } finally {
      // What was renamed into place is gone from beside its file already.
      await Promise.all(staged.map(({ temp }) => rm(temp, { force: true })));
    }
    pending = again.map((file) => ({ file }));
  }
  done.finished = pending.length === 0;
  return done;
}

/**
 * A due file's replacement, written beside it, with the size and change
 * time of the file it was read from.
 */
type Staged = { file: string; temp: string; replaced: number; size: number; mtimeMs: number };

/**
 * Write a file's replacement beside it: what `read` kept, while the file is
 * still as it was read, and otherwise the file read and replaced again.
 */
async function stage(
  file: string,
  read: DueFile | undefined,
  rule: ScrubRule,
  legacy: readonly LegacyCalls[],
): Promise<Staged | undefined> {
  let facts: Stats;
  try {
    facts = await stat(file);
  } catch {
    return undefined;
  }
  const found =
    read?.written !== undefined && facts.size === read.size && facts.mtimeMs === read.mtimeMs
      ? read
      : await dueIn(file, rule, legacy, undefined, keptWhole());
  if (found?.written === undefined) return undefined;
  const temp = `${file}.${process.pid}.outside`;
  try {
    await writeFile(temp, found.written, { mode: facts.mode & 0o777 });
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return { file, temp, replaced: found.replaced, size: found.size, mtimeMs: found.mtimeMs };
}

/**
 * Put a replacement in its file's place while the file is still the size
 * and change time it was read at, keeping the file's times: only the file's
 * facts are read and nothing yields. Answers how many it replaced, 0 for a
 * file gone since, or undefined for one written since.
 * The times stay because readers pick the live copy of a Claude
 * conversation, left in several login folders, by the one written last
 * (`carryTranscript`, `newestClientTranscript`): a scrub that dated a frozen
 * copy now would make it win over the conversation's live copy.
 */
function place(staged: Staged): number | undefined {
  let facts: Stats;
  try {
    facts = statSync(staged.file);
  } catch {
    return 0;
  }
  if (facts.size !== staged.size || facts.mtimeMs !== staged.mtimeMs) return undefined;
  renameSync(staged.temp, staged.file);
  utimesSync(staged.file, facts.atime, facts.mtime);
  return staged.replaced;
}
