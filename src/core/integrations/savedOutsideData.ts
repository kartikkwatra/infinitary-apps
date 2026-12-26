import { basename, join, sep } from "node:path";
import {
  type KeptOutsideData,
  type OutsideDataDeleted,
  outsideDataDeletedNote,
} from "@shared/savedOutsideData";
import { type AppPaths, crewmateSessionsDir, crewmateTempDir } from "../paths";
import {
  type LegacyCalls,
  type Scrubbed,
  scrubText,
  scrubValue,
} from "../storage/outsideDataScrub";
import type { TaskRecord } from "../storage/taskRecords";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";
import {
  ClaudeFiles,
  ClearedFiles,
  conversationFiles,
  type DueKind,
  dueRule,
  removeSavedFiles,
  sessionIdsIn,
  textFilesUnder,
  writeDue,
} from "./outsideDataFiles";
import { FIRSTMATE_READER, type OutsideReads } from "./outsideReads";

/**
 * Words from outside, kept no longer than their kind declares (INF-952,
 * INF-1094; docs/task-retention.md, "Words from outside").
 *
 * The integrations fence what an agent reads from a kind that declares it
 * (`@shared/outsideData`) and note which conversation received it, and when
 * (`OutsideReads`). This pass puts a short note where those words were, in
 * the files that conversation is saved in - the session the app keeps, its
 * copy of a Claude session, and the Claude client's own transcript with the
 * outputs it saved beside it - and in the rules' runs that carried them.
 * Every file and every other line stays; the captain's D2 keeps sessions,
 * and their answer on INF-952 chose replacing a passage over removing one.
 * A crewmate's conversation on a computer that runs work is replaced there,
 * through that computer, with this Mac's copy of its record (`placed`).
 *
 * `sweep` replaces what is past its kind's days, reading only the
 * conversations the ledger names; `deleteNow` replaces everything read so
 * far in every conversation, words read before the fence existed included
 * (`LegacyCalls`). A conversation in a turn is never rewritten under its
 * writer: it is let go of first, between turns, and one still working, or
 * on a computer out of reach or not updated yet, is read again on a later
 * sweep.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What one placed task's visit came to (`SavedOutsideDataOptions.placed`):
 * its conversation there and this Mac's copy changed or held nothing due,
 * it is working, its computer is no longer on the list (`gone`, so this
 * Mac's copy is all there is), or it follows once its computer is back in
 * reach or updated. With `stays`, those of the named files are still in its
 * hand-over folder there.
 */
export type PlacedOutsideVisit =
  | "changed"
  | "unchanged"
  | "waiting"
  | "gone"
  | { computer: string; until: "reach" | "update" }
  | { visit: "changed" | "unchanged" | "waiting"; stays: readonly string[] };

/** What is due in one pass, as data a computer that runs work can be sent. */
export type OutsideDue = { kinds: readonly DueKind[]; legacy: readonly LegacyCalls[] };

/**
 * The copies of task folders that moves and joins set aside, here and on the
 * computers that run work, which no conversation opens and no ledger names
 * (`SetAsideEverywhere`).
 */
export type SetAsideOutside = {
  /** Replaces what is due wherever it was not looked for within the hour. */
  sweep: (due: OutsideDue) => Promise<void>;
  /** Replaces what is due everywhere now, and answers the tasks whose copies changed. */
  delete: (due: OutsideDue) => Promise<ReadonlySet<string>>;
  /** Removes files from outside, by kept name, from a task's hand-over folders set aside here, and answers those one could not let go of. */
  deleteFiles: (taskId: string, files: readonly string[]) => Promise<readonly string[]>;
};

export type SavedOutsideDataOptions = {
  paths: AppPaths;
  reads: OutsideReads;
  task: (taskId: string) => TaskRecord | undefined;
  tasks: () => readonly TaskRecord[];
  /** Each fenced kind and how long its words stay (`IntegrationBinding.kept`). */
  kept: () => readonly KeptOutsideData[];
  /** The names an unfenced call reached each kind by. */
  legacy: () => readonly LegacyCalls[];
  /** Every folder the Claude client keeps transcripts in: `~/.claude` and each Claude account's own. */
  claudeConfigDirs: () => readonly string[];
  /** The first mate's Claude session ids, the current one before its first copy included. */
  firstmateClaudeSessions: () => readonly string[];
  /** The first mate's Pi session file, which its seat resumes on a Pi model; absent when none. */
  firstmateSessionFile?: () => string | undefined;
  /** The live conversations' owners: the supervisor's crewmates and the first mate. */
  conversations: {
    /** In a turn, or opening: its files are left for a later sweep, unread. */
    busy: (reader: string) => boolean;
    /** Let go of it between turns, so its next turn opens it from its files; false when it could not. */
    release: (reader: string) => Promise<boolean>;
    /** A live conversation holds its files now. */
    held: (reader: string) => boolean;
  };
  /**
   * A task whose conversation a computer that runs work holds: what is due
   * goes there, by that computer, and from this Mac's copy of its record
   * (`PlacedSessions.deleteOutside`), with the files from outside due in
   * its hand-over folder there, by kept name. Any answer but `gone` or a
   * later one means that computer removed them, less those in its `stays`.
   * With `filesOnly`, none of the conversation's words is due.
   */
  placed: (
    record: TaskRecord,
    due: OutsideDue,
    files: readonly string[],
    filesOnly: boolean,
  ) => Promise<PlacedOutsideVisit>;
  /** The rules' runs: their prompts and events, rewritten by their one writer. */
  runs: { rewrite: (scrub: (text: string, at: number) => Scrubbed<string>) => number };
  /** The first mate's messages no turn was handed yet, rewritten by their one writer. */
  inbox: { rewrite: (scrub: (payload: unknown) => Scrubbed<unknown>) => number };
  /**
   * Panels' stores that hold words from outside (`PanelOutsideData`): each
   * sweep drops their keys past the cutoff of a kind they read, and the
   * captain's delete empties them. Absent, no panel reads a kept kind.
   */
  panels?: {
    sweep: (cutoffs: ReadonlyMap<string, number>) => number;
    deleteAll: () => number;
  };
  /** Absent, nothing was ever set aside. */
  setAside?: SetAsideOutside;
  now: () => number;
  log: (line: string) => void;
};

/** A conversation that follows once its computer is back in reach, or updated. */
type Later = { computer: string; until: "reach" | "update" };

type Visit = "changed" | "unchanged" | "waiting" | "gone" | Later;

/** Which conversation a visit is for, and what of it is due. */
type Visiting = {
  reader: string;
  due: OutsideDue;
  cutoff: number;
  /** Every file of the conversation is read, whatever its age: the captain's delete. */
  full: boolean;
  /** False for one due only for a saved file, whose words are not read again for it. */
  wordsDue: boolean;
  claude: () => Promise<ClaudeFiles>;
};

export class SavedOutsideData {
  private pass: Promise<unknown> = Promise.resolve();
  /** What a visit still to be finished need not read again, by conversation. */
  private readonly unfinished = new Map<string, ClearedFiles>();

  constructor(private readonly options: SavedOutsideDataOptions) {}

  /**
   * The captain's delete: everything read so far goes from every
   * conversation, now, or once a working one pauses or its computer is
   * back in reach or updated. With a kind's label, only that kind's words
   * go, as when a row of that kind is removed. A conversation whose
   * set-aside copy changed counts as one deleted from, once.
   */
  async deleteNow(label?: string): Promise<OutsideDataDeleted> {
    const { readers, visits, aside } = await this.queue(async () => {
      this.options.reads.setDeleteBefore(this.options.now(), label);
      this.panelsDo(() =>
        label === undefined
          ? this.options.panels?.deleteAll()
          : this.options.panels?.sweep(this.cutoffs()),
      );
      const due = this.due();
      // Beside the live conversations' queue, which a first read of every set-aside folder would hold up.
      const aside = due && this.options.setAside?.delete(due);
      const readers = [FIRSTMATE_READER, ...this.options.tasks().map((task) => task.id)];
      return { readers, visits: await this.visitAll(readers, { full: true }), aside };
    });
    const changed = new Set(await aside);
    const later = new Map<string, Later & { conversations: number }>();
    for (const [index, visit] of visits.entries()) {
      const reader = readers[index] ?? "";
      if (visit === "changed") changed.add(reader);
      // It follows, so it is not counted as deleted from yet.
      else if (visit === "waiting" || typeof visit === "object") changed.delete(reader);
      if (typeof visit !== "object") continue;
      const key = `${visit.until}:${visit.computer}`;
      const counted = later.get(key) ?? { ...visit, conversations: 0 };
      counted.conversations += 1;
      later.set(key, counted);
    }
    return {
      conversations: changed.size,
      waiting: visits.filter((visit) => visit === "waiting").length,
      ...(later.size > 0 ? { elsewhere: [...later.values()] } : {}),
    };
  }

  /** The conversations whose words are now past their days, or before the captain's delete, and the set-aside copies. */
  async sweep(): Promise<void> {
    const due = this.due();
    const aside = due && this.options.setAside?.sweep(due);
    await this.queue(async () => {
      const cutoff = this.cutoff();
      if (cutoff === undefined) return;
      this.panelsDo(() => this.options.panels?.sweep(this.cutoffs()));
      const readers = this.options.reads.due(cutoff, this.cutoffs());
      if (readers.length) await this.visitAll(readers, { full: false });
    });
    await aside;
  }

  /** A panel's store that could not be cleaned is said, and the conversations still go. */
  private panelsDo(run: () => unknown): void {
    try {
      run();
    } catch (error) {
      this.options.log(
        `[outside] panels' stores not cleaned: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** One pass at a time: a delete waits for a sweep under way, and the other way round. */
  private queue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pass.then(run, run);
    this.pass = next.catch(() => {});
    return next;
  }

  /** The moment before which every kept kind's words are due; the longest-kept kind decides. */
  private cutoff(): number | undefined {
    const cutoffs = [...this.cutoffs().values()];
    return cutoffs.length ? Math.min(...cutoffs) : undefined;
  }

  private cutoffs(): Map<string, number> {
    const now = this.options.now();
    return new Map(
      this.options
        .kept()
        .map((kind) => [
          kind.label,
          Math.max(
            now - kind.days * DAY_MS,
            this.options.reads.deleteBefore(kind.label) ?? Number.NEGATIVE_INFINITY,
          ),
        ]),
    );
  }

  /** What is due now; undefined when no kind of words is kept for a while. */
  private due(): OutsideDue | undefined {
    const cutoffs = this.cutoffs();
    if (cutoffs.size === 0) return undefined;
    return {
      kinds: this.options.kept().map((kind) => ({
        label: kind.label,
        until: cutoffs.get(kind.label) ?? Number.NEGATIVE_INFINITY,
        note: outsideDataDeletedNote(kind.what),
      })),
      legacy: this.options.legacy(),
    };
  }

  private async visitAll(readers: readonly string[], mode: { full: boolean }): Promise<Visit[]> {
    const cutoff = this.cutoff();
    const due = this.due();
    if (cutoff === undefined || !due) return [];
    // Listed once a visit first needs it: a pass that reaches only computers that run work lists nothing.
    let listed: Promise<ClaudeFiles> | undefined;
    const claude = () => {
      listed ??= ClaudeFiles.list(this.options.claudeConfigDirs());
      return listed;
    };
    const visits: Visit[] = [];
    for (const reader of readers) {
      const wordsDue = mode.full || this.options.reads.earliestDue(reader, cutoff) !== undefined;
      let visit: Visit;
      let filesStay = false;
      try {
        ({ visit, filesStay } = await this.visit({
          reader,
          due,
          cutoff,
          claude,
          wordsDue,
          ...mode,
        }));
      } catch (error) {
        this.options.log(
          `[outside-data] ${reader}: ${error instanceof Error ? error.message : String(error)}`,
        );
        visit = "waiting";
      }
      if (visit === "changed" || visit === "unchanged") this.options.reads.settle(reader, cutoff);
      else if (visit === "gone") this.options.reads.forget(reader);
      // A conversation still working, one this pass could not finish, and
      // one whose computer it could not ask are visited again on the next
      // sweep, whatever their files' age. A saved file alone stays due by itself.
      else if (wordsDue) this.options.reads.retry(reader);
      if (visit === "changed" || visit === "unchanged" || visit === "gone")
        this.unfinished.delete(reader);
      // Its words are done, and the saved file still there follows.
      visits.push(filesStay && typeof visit === "string" ? "waiting" : visit);
    }
    return visits;
  }

  /** One conversation's due files and words; `filesStay` when its hand-over folder still holds a due file. */
  private async visit(visiting: Visiting): Promise<{ visit: Visit; filesStay: boolean }> {
    const { reader, wordsDue } = visiting;
    if (reader === FIRSTMATE_READER)
      return { visit: await this.visitWords(visiting), filesStay: false };
    const record = this.options.task(reader);
    if (!record) return { visit: "gone", filesStay: false };
    const { there, filesStay } = await this.visitFiles(record, visiting);
    if (there !== undefined && there !== "gone") return { visit: there, filesStay };
    if (!wordsDue) return { visit: "unchanged", filesStay };
    // A computer no longer on the list leaves this Mac's copy as all there is, and nothing
    // finishes a line its copying was cut in.
    const task = { record, noWriter: there === "gone" };
    return { visit: await this.visitWords(visiting, task), filesStay };
  }

  /**
   * Files from outside saved into a task's hand-over folder go once their
   * kind's words do, from its set-aside copies too. One that stays, such as
   * one another program holds open, keeps its name in the ledger for the
   * next sweep and holds up none of the conversation's words. For a task on
   * a computer that runs work, that computer's visit is `there`.
   */
  private async visitFiles(
    record: TaskRecord,
    { reader, due, cutoff, wordsDue }: Visiting,
  ): Promise<{ there?: Visit; filesStay: boolean }> {
    const files = this.options.reads.dueFiles(reader, cutoff, this.cutoffs());
    const aside =
      files.length > 0 ? ((await this.options.setAside?.deleteFiles(reader, files)) ?? []) : [];
    const removedBut = (stays: readonly string[]) =>
      this.options.reads.removed(
        reader,
        files.filter((file) => !stays.includes(file) && !aside.includes(file)),
      );
    if (!record.deviceId) {
      const dir = join(crewmateTempDir(this.options.paths, record.id), HANDOVER_IN_DIR_NAME);
      const stays = await removeSavedFiles(dir, files);
      for (const { error } of stays)
        this.options.log(
          `[outside-data] ${reader}'s saved file stays: ${error instanceof Error ? error.message : String(error)}`,
        );
      removedBut(stays.map(({ file }) => file));
      return { filesStay: stays.length > 0 };
    }
    // Its conversation is on the computer that runs it: that computer replaces it there.
    const answer = await this.options.placed(record, due, files, !wordsDue);
    if (typeof answer === "object" && "until" in answer) return { there: answer, filesStay: false };
    const { visit, stays } =
      typeof answer === "object" ? answer : { visit: answer, stays: [] as readonly string[] };
    // With that computer no longer on the list (`gone`), nothing can reach a file saved there, so
    // it leaves the ledger as a removed one does.
    removedBut(stays);
    return { there: visit, filesStay: stays.length > 0 };
  }

  /** The words due in the files a conversation is saved in on this computer: a task's, or the first mate's without one. */
  private async visitWords(
    { reader, due, cutoff, full, claude }: Visiting,
    task?: { record: TaskRecord; noWriter: boolean },
  ): Promise<Visit> {
    const record = task?.record;
    const noWriter = task?.noWriter ?? false;
    const rule = dueRule(due.kinds);
    const legacy = due.legacy;
    let records = 0;
    if (!record) {
      // A rule's events reach the first mate: its runs, and its messages still waiting.
      const at = this.options.now();
      records += this.options.runs.rewrite((text, firedAt) => scrubText(text, rule, firedAt));
      records += this.options.inbox.rewrite((payload) => scrubValue(payload, rule, at));
    }
    // Asked before listing: a conversation still working is visited again on the next minute's sweep.
    if (this.options.conversations.busy(reader)) return "waiting";
    const listed = await claude();
    const files = record
      ? conversationFiles(
          {
            dir: crewmateSessionsDir(this.options.paths, record.id),
            ...(record.sessionFile ? { token: record.sessionFile } : {}),
          },
          listed,
        )
      : this.firstmateFiles(listed);
    const since = full ? undefined : this.options.reads.earliestDue(reader, cutoff);
    const cleared = this.unfinished.get(reader) ?? new ClearedFiles();
    this.unfinished.set(reader, cleared);
    const { due: dueFiles, unread } = await cleared.dueIn(files, { ...due, noWriter }, since);
    let changed = records;
    if (dueFiles.length > 0) {
      // The first mate keeps every conversation it ever had, and words read
      // a month ago sit in ones it left long since. Letting go of the live
      // conversation for those makes its next turn open it again, read the
      // whole context again and wait for the client: only its own files need it.
      const live = reader === FIRSTMATE_READER ? this.firstmateLive() : () => true;
      const liveDue = dueFiles.filter((due) => live(due.file)).length;
      if (liveDue > 0) {
        if (!(await this.options.conversations.release(reader))) return "waiting";
        this.options.log(
          `[outside-data] ${reader}: let go of its conversation to rewrite ${liveDue} of its files (${dueFiles.length} due)`,
        );
      }
      const written = await writeDue(
        dueFiles,
        { ...rule, noWriter },
        legacy,
        // A file the live conversation opened since it was listed waits for a later sweep.
        () => dueFiles.some((due) => live(due.file)) && this.options.conversations.held(reader),
      );
      if (!written.finished) return "waiting";
      if (liveDue === 0 && written.changed.length > 0)
        this.options.log(
          `[outside-data] ${reader}: rewrote ${written.changed.length} earlier conversation files and kept its conversation open`,
        );
      changed += written.replaced;
    }
    if (unread.length > 0) throw new Error(unread.join("; "));
    return changed ? "changed" : "unchanged";
  }

  /**
   * The files the first mate's seat resumes from: the current Claude
   * session's transcript, its outputs and the app's copy, and the Pi
   * session file, each named by its id. Read again at each call, as a new
   * session can start while the pass runs.
   */
  private firstmateLive(): (file: string) => boolean {
    return (file) => {
      const piFile = this.options.firstmateSessionFile?.();
      const ids = [
        ...this.options.firstmateClaudeSessions(),
        ...(piFile ? [basename(piFile, ".jsonl")] : []),
      ].filter((id) => id.length > 0);
      const name = basename(file);
      const folders = file.split(sep);
      return ids.some((id) => name.startsWith(id) || folders.includes(id));
    };
  }

  private firstmateFiles(claude: ClaudeFiles): string[] {
    const { firstmateSessionsDir, firstmateClaudeDir, supervisionSessionsDir } = this.options.paths;
    const files = [
      ...textFilesUnder(firstmateSessionsDir),
      ...textFilesUnder(firstmateClaudeDir),
      ...textFilesUnder(supervisionSessionsDir),
    ];
    const ids = new Set([
      ...sessionIdsIn(firstmateClaudeDir),
      ...this.options.firstmateClaudeSessions(),
    ]);
    for (const id of ids) files.push(...claude.filesOf(id));
    return files;
  }
}
