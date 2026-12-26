import { access, lstat, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { SET_ASIDE_WORDS_ORDER, setAsideWordsOrders } from "@shared/outsideWordsSetAside";
import { HANDOVER_FILE_NAME } from "@shared/work";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import { kindAt } from "../files/noFollow";
import {
  dueAmong,
  dueRule,
  type OutsideDue,
  removeSavedFiles,
  textFilesUnder,
  writeDueOutsideData,
} from "../integrations";
import { answersDir } from "../session/answerFiles";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";
import { COMMAND_OUTPUT_DIR_NAME } from "../tasks/keptFilesStore";
import { TEMP_DIR_NAME } from "../tasks/taskTemp";
import { arriveUnderWay } from "./arriving";
import { MOVED_AWAY_DIR } from "./record";
import {
  foldersIn,
  removeSetAsideSignIns,
  type SetAsideTask,
  setAsideTasks,
} from "./setAsideTasks";

/**
 * What the last pass read, under `moved-away/` beside the moves' folders and
 * never in one, so it recreates no folder a removal took and changes no time
 * a move's folder is told apart by. It holds no words, only sizes and times.
 */
const READ_FILE = "outside-words.json";

/** A task folder as a pass left it: its text files' count, size and newest change, and when the earliest words of each kind still in it were read. */
const folderReadSchema = z.object({
  files: z.number(),
  bytes: z.number(),
  newest: z.number(),
  left: z.record(z.string(), z.number()),
});
type FolderRead = z.infer<typeof folderReadSchema>;

const readFileSchema = z.object({
  /** The kinds and call names the folders were read for: another one reads them all again. */
  kinds: z.string(),
  folders: z.record(z.string(), folderReadSchema),
});

/**
 * The words from outside in the task folders moves and joins set aside on
 * one computer (docs/task-retention.md, "Words from outside"). No run opens
 * those copies and no ledger names them, so the first pass reads each whole
 * and keeps when what it left there is due; a later one reads only a folder
 * with something due, or one that changed.
 */
export class SetAsideWords {
  private pass: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly homeData: string,
    private readonly log: (line: string) => void,
  ) {}

  /**
   * Replaces what is due in every folder, and answers the tasks whose copies
   * changed. A folder it could not finish keeps no note, so the next pass
   * reads it again.
   */
  delete(due: OutsideDue): Promise<string[]> {
    const run = async () => {
      const tasks = await setAsideTasks(this.homeData);
      if (tasks.length === 0) return [];
      const kinds = JSON.stringify([due.kinds.map((kind) => kind.label).sort(), due.legacy]);
      const last = await this.lastRead(kinds);
      const read: Record<string, FolderRead> = {};
      const changed = new Set<string>();
      for (const task of tasks) {
        await nextTurn();
        try {
          const done = await readFolder(task, due, last[task.at]);
          if (done.changed) changed.add(task.taskId);
          if (done.unread.length > 0) throw new Error(done.unread.join("; "));
          read[task.at] = done.read;
        } catch (error) {
          // One folder's fault, such as its removal meanwhile, never keeps another's words.
          this.fault(task.taskId, error);
        }
      }
      this.keep({ kinds, folders: read });
      return [...changed];
    };
    const next = this.pass.then(run, run);
    this.pass = next.catch(() => {});
    return next;
  }

  /**
   * Removes files from outside, by kept name, from each set-aside copy of a
   * task's hand-over folder, and answers those a copy still holds, such as
   * one open in another program on Windows.
   */
  async deleteFiles(taskId: string, files: readonly string[]): Promise<string[]> {
    const stays = new Set<string>();
    for (const task of await setAsideTasks(this.homeData)) {
      if (task.taskId !== taskId) continue;
      for (const { file, error } of await removeSavedFiles(handedOverIn(task.dir), files)) {
        stays.add(file);
        this.fault(taskId, error);
      }
    }
    return [...stays];
  }

  private fault(taskId: string, error: unknown): void {
    this.log(
      `[outside-data] a set-aside folder of ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  private get file(): string {
    return join(this.homeData, MOVED_AWAY_DIR, READ_FILE);
  }

  private async lastRead(kinds: string): Promise<Record<string, FolderRead>> {
    try {
      const last = readFileSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
      return last.kinds === kinds ? last.folders : {};
    } catch {
      return {};
    }
  }

  private keep(read: z.infer<typeof readFileSchema>): void {
    try {
      writePrivate(this.file, `${JSON.stringify(read)}\n`);
    } catch (error) {
      this.log(`[outside-data] ${READ_FILE} was not kept: ${String(error)}`);
    }
  }
}

const handedOverIn = (taskDir: string) => join(taskDir, TEMP_DIR_NAME, HANDOVER_IN_DIR_NAME);

/**
 * What a computer that runs work keeps for its home beside a conversation,
 * until the home answers: a steer no turn read (`turn_ended`), and the end
 * of a finished background command's output (`PlacedJob.exit`).
 */
const UNANSWERED_FILES = ["outbox.jsonl", "jobs.json"];

/**
 * The text files a set-aside task's words are in: its conversations, the
 * callbacks' answers of one that ran on another computer, the outputs saved
 * apart from a conversation, and what its home never answered. A file its
 * crewmate made is none of them.
 */
async function wordFiles(dir: string): Promise<string[]> {
  const temp = join(dir, TEMP_DIR_NAME);
  const folders = [
    join(dir, "sessions"),
    join(dir, "placed"),
    join(dir, COMMAND_OUTPUT_DIR_NAME),
    answersDir(temp),
    ...(await clientOutputs(temp)),
  ];
  const files = folders.flatMap((folder) => textFilesUnder(folder));
  for (const name of UNANSWERED_FILES) {
    const file = join(dir, name);
    if ((await kindAt(file)) === "file") files.push(file);
  }
  return files;
}

/**
 * Where the Claude client keeps its background commands' output, in the
 * scratch a crewmate's session gives it (docs/claude-client.md):
 * `claude-<uid>/<project>/<session>/tasks`.
 */
async function clientOutputs(temp: string): Promise<string[]> {
  const found: string[] = [];
  for (const scratch of await foldersIn(temp))
    for (const project of scratch.startsWith("claude-") ? await foldersIn(join(temp, scratch)) : [])
      for (const session of await foldersIn(join(temp, scratch, project)))
        found.push(join(temp, scratch, project, session, "tasks"));
  return found;
}

async function factsOf(files: readonly string[]): Promise<Omit<FolderRead, "left">> {
  let bytes = 0;
  let newest = 0;
  for (const file of files) {
    const facts = await lstat(file);
    bytes += facts.size;
    newest = Math.max(newest, facts.mtimeMs);
  }
  return { files: files.length, bytes, newest };
}

/** The kept names of saved files that words from outside name, as an answer that saved one does. */
const NAMED_FILES = new RegExp(HANDOVER_FILE_NAME.source.slice(1, -1), "g");

async function readFolder(
  { dir }: SetAsideTask,
  due: OutsideDue,
  last: FolderRead | undefined,
): Promise<{ read: FolderRead; changed: boolean; unread: string[] }> {
  const files = await wordFiles(dir);
  const facts = await factsOf(files);
  const until = new Map(due.kinds.map((kind) => [kind.label, kind.until]));
  if (
    last?.files === facts.files &&
    last.bytes === facts.bytes &&
    last.newest === facts.newest &&
    !Object.entries(last.left).some(([label, at]) => at <= (until.get(label) ?? -Infinity))
  )
    return { read: last, changed: false, unread: [] };
  const rule = { ...dueRule(due.kinds), noWriter: true };
  const left: Record<string, number> = {};
  const saved = new Set<string>();
  const noting: typeof rule = {
    ...rule,
    due: (label, at, words) => {
      if (!rule.due(label, at)) {
        if (until.has(label)) left[label] = Math.min(at, left[label] ?? at);
        return false;
      }
      for (const [name] of words?.matchAll(NAMED_FILES) ?? []) saved.add(name);
      return true;
    },
  };
  const { due: found, unread } = await dueAmong(files, noting, due.legacy);
  // Before the words that name them go, so a file that could not be removed is named again by the next pass.
  const [stays] = await removeSavedFiles(handedOverIn(dir), [...saved]);
  if (stays) throw stays.error;
  if (found.length === 0) return { read: { ...facts, left }, changed: false, unread };
  const written = await writeDueOutsideData(found, rule, due.legacy);
  if (!written.finished) throw new Error("a file was written again each time its due words were");
  return { read: { ...(await factsOf(files)), left }, changed: written.replaced > 0, unread };
}

/**
 * Whether the folders set aside beside this work folder are the work run's to
 * clean: a first mate that lives there has its own app do it, and one
 * arriving is moving them now.
 */
async function cleansSetAside(workDir: string): Promise<boolean> {
  if (basename(workDir) !== "work" || arriveUnderWay(workDir)) return false;
  return access(join(dirname(workDir), "firstmate.db")).then(
    () => false,
    () => true,
  );
}

/**
 * The set-aside task folders on a computer that runs work, such as the one a
 * first mate left: their sign-ins go as its run starts, and their words from
 * outside when the home sends `inf:computer:set-aside-words`.
 */
export function setAsideWordsOnWork(
  workDir: string,
  log: (line: string) => void,
): (args: unknown) => Promise<{ tasks: string[] }> {
  const homeData = dirname(workDir);
  const words = new SetAsideWords(homeData, log);
  void cleansSetAside(workDir).then((cleans) =>
    cleans ? removeSetAsideSignIns(homeData) : undefined,
  );
  return async (args) => {
    const [due] = setAsideWordsOrders[SET_ASIDE_WORDS_ORDER].request.parse(args);
    return { tasks: (await cleansSetAside(workDir)) ? await words.delete(due) : [] };
  };
}
