import type { ChangeFileStat } from "@shared/changeFileStat";
import type { UnremovedMounts } from "@shared/folderMounts";
import { DeviceOutOfReachError } from "../connection/connection";
import { FolderHoldsMount } from "../folderMounts";
import { checkFile } from "../knowledge/sources";
import { CopyInUse } from "../workspace/copyInUse";
import { CopyHoldsUnreadFiles } from "../workspace/taskClone";
import { holdsUnmergedWork, type UnmergedWork } from "../workspace/unmergedWork";
import type { KeptWork } from "../workspace/workspaceService";

/**
 * A computer's working copies, read and retired from the home through the
 * computer port (`./computers.ts`), and the one rule that removes one
 * (`retireCopy`), whether its task closed or no record explains it.
 * The home's own copies answer by direct calls (`./homeCopies.ts`); a
 * computer that runs work's answer by orders over the link
 * (`PlacedCopies.copiesOn`), and that computer checks the same reading
 * before it deletes anything (`WorkingCopies.retire`).
 */

/**
 * What a task's working copy holds that never merged, or that it has none.
 * A task branch left with no folder, as a removal cut short leaves one, is
 * a copy too: its folder is gone and its branch holds the work.
 */
export type CopyStatus =
  | { present: false }
  | (UnmergedWork & {
      present: true;
      /**
       * The copy's folder on that computer; null when only its task branch
       * is left, absent from a computer on an older contract.
       */
      folder?: string | null;
      /** Its task branch when no folder is left beside it. */
      leftoverBranch?: string;
      /**
       * Where the project it was cloned from lives, as its clone saved it;
       * null for a computer's own local workspace, absent where nobody says.
       */
      origin?: string | null;
      /** The branch its checkout is on, absent when detached or unread. */
      branch?: string | null;
    });

/**
 * One task's working copy on the computer that holds it, the same facts on
 * every computer (docs/helper.md, "A task's working copy"), built by
 * `copyShapeOf` from what that computer reads of its own copies.
 */
export type CopyShape = {
  /** Its folder there; null when no folder is there. */
  folder: string | null;
  /** What it holds that never merged; null when it holds no copy. A copy that cannot be read throws. */
  unmerged: UnmergedWork | null;
  /**
   * Its task closed and the copy is still there: the save before its
   * removal failed, or has not run since the close.
   */
  kept: boolean;
  /** Its task branches there that have no folder beside them. */
  leftoverBranches: string[];
};

/** What one computer reads of a task's copy there, for `copyShapeOf`. */
export type CopyFacts = {
  status: (taskId: string) => Promise<CopyStatus>;
  /** Whether the task is closed: on the home's record, or as that computer holds it. */
  closed: (taskId: string) => boolean;
};

/**
 * The one function that builds a task's copy shape, on the home for its
 * own copies and for a computer that runs work's from that computer's
 * answer, and on that computer for its own. A copy nobody can read has no
 * unmerged reading, never an empty one.
 */
export async function copyShapeOf(taskId: string, facts: CopyFacts): Promise<CopyShape> {
  const status = await facts.status(taskId);
  if (!status.present) return { folder: null, unmerged: null, kept: false, leftoverBranches: [] };
  const folder = status.folder ?? null;
  return {
    folder,
    unmerged: { dirty: status.dirty, unlandedCommits: status.unlandedCommits },
    kept: facts.closed(taskId),
    leftoverBranches: status.leftoverBranch ? [status.leftoverBranch] : [],
  };
}

export type ComputerCopiesSide = {
  /** Committed file metadata relative to the destination, never the patch. An unreadable version supplies no facts. */
  fileStats: (
    taskId: string,
    head: string,
    base?: string,
    batchBases?: readonly string[],
  ) => Promise<ChangeFileStat[] | undefined>;
  /** The tasks it holds a working copy, a folder or a leftover task branch for. */
  list: () => Promise<string[]>;
  status: (taskId: string) => Promise<CopyStatus>;
  /** The task's copy there, in the one shape every computer builds (`copyShapeOf`). */
  shape: (taskId: string) => Promise<CopyShape>;
  /**
   * Saves what the copy holds that never merged as one commit on the
   * task's kept ref there; null when nothing is unmerged, unless
   * `keepAlways` asks for the save anyway. Throws when it cannot save.
   */
  keep: (taskId: string, options?: { keepAlways?: boolean }) => Promise<KeptWork | null>;
  /**
   * Brings the kept commit into the home's repository `repoDir`, on the
   * task's kept ref. The home's own copy holds it there already.
   */
  take: (taskId: string, kept: KeptWork, repoDir: string) => Promise<void>;
  /**
   * Removes the copy, which holds no work beyond `kept` (the commit the
   * home holds, or null for none): refuses with `CopyHoldsUnkeptWork` or
   * `CopyHoldsUnreadFiles` when it does, with `FolderHoldsMount` when
   * something is mounted in it, with `CopyInUse` while a program is using
   * it, or over the link with `CopyKeptThere`.
   */
  retire: (taskId: string, kept: string | null) => Promise<void>;
  /**
   * The person's own discard of a closed task's kept copy: removed with
   * whatever it holds, never saved. Refuses, in words a person reads, a
   * computer out of reach or too old to take it.
   */
  discard: (taskId: string) => Promise<void>;
  /**
   * Kept knowledge sources naming a file, each checked against that file in
   * the task's copy there, in order (`checkFile`); undefined while that
   * computer cannot check them.
   */
  checkFiles: (
    taskId: string,
    files: readonly CheckedFile[],
  ) => Promise<readonly FileCheck[] | undefined>;
};

/** A file a kept source names, as it was when kept. */
export type CheckedFile = {
  path: string;
  fileDigest: string;
  commit: string | null;
  dirty: boolean;
};

/** How a kept file reads in a task's copy now. */
export type FileCheck = {
  state: "unchanged" | "changed" | "missing" | "unknown";
  detail: string;
};

/** A copy holding edits or commits that neither merged nor are kept at the home: it stays. */
export class CopyHoldsUnkeptWork extends Error {
  constructor() {
    // i18n-exempt: an error's message, which reaches Error through super
    super("This task's working copy holds unmerged work the home has not kept.");
  }
}

/**
 * Another computer refused to remove a copy, in that computer's words: it
 * stays. Its own error crosses the link as words alone, so the side that
 * asked says that they are a refusal; `mounts` when that computer named
 * them as why.
 */
export class CopyKeptThere extends Error {
  constructor(
    message: string,
    readonly mounts?: UnremovedMounts,
  ) {
    super(message);
  }
}

/**
 * The check every side makes before it deletes a copy: `unkept` is the
 * one reading (`unmergedWork`) taken against the commit the home holds.
 */
export function refuseUnkeptWork(unkept: UnmergedWork): void {
  if (holdsUnmergedWork(unkept)) throw new CopyHoldsUnkeptWork();
}

export type CopyRetirement =
  /** Gone, with what it held saved first when anything never merged. */
  | { outcome: "removed"; kept: KeptWork | null }
  /** It stays exactly as it was: its save failed, it holds work the save did not, its `mounts`, or a program is using it (`inUse`). */
  | { outcome: "kept"; reason: string; mounts?: UnremovedMounts; inUse?: true }
  /** It stays: its work has nowhere at the home to be kept (`retireCopy`'s `home`). */
  | { outcome: "nowhere"; kept: KeptWork };

/**
 * The one rule that removes a task's working copy on any computer
 * (docs/helper.md, "Its working copies"): what it holds that never merged
 * is saved as one commit there, that commit is brought to the home's
 * repository `home` names, and only then is the copy removed, by a side
 * that checks first it holds nothing beyond the kept commit. No step
 * guesses: a save that fails, a copy holding work the save did not,
 * something mounted in it or a program using it, whose work is saved by
 * then, keeps the copy as it was, as does another computer's refusal to
 * remove it; a kept commit with no repository at the home keeps it too. A
 * step that fails on the way, as over a link, throws, and the copy stays
 * until the next try, a save or a removal cut off by the link included.
 */
export async function retireCopy(
  side: ComputerCopiesSide,
  taskId: string,
  options: {
    keepAlways?: boolean;
    /** The home's repository for the kept work, read once a save is made; undefined has none. */
    home: (kept: KeptWork) => Promise<string | undefined>;
  },
): Promise<CopyRetirement> {
  let kept: KeptWork | null;
  try {
    kept = await side.keep(taskId, options.keepAlways ? { keepAlways: true } : {});
  } catch (caught) {
    // A link that went proves nothing about the save: the next contact tries again.
    if (caught instanceof DeviceOutOfReachError) throw caught;
    return { outcome: "kept", reason: messageOf(caught), ...heldBy(caught) };
  }
  if (kept) {
    const repoDir = await options.home(kept);
    if (!repoDir) return { outcome: "nowhere", kept };
    await side.take(taskId, kept, repoDir);
  }
  try {
    await side.retire(taskId, kept?.sha ?? null);
  } catch (caught) {
    if (caught instanceof CopyInUse) return { outcome: "kept", reason: caught.reason, inUse: true };
    if (
      caught instanceof CopyHoldsUnkeptWork ||
      caught instanceof CopyHoldsUnreadFiles ||
      caught instanceof FolderHoldsMount ||
      caught instanceof CopyKeptThere
    )
      return { outcome: "kept", reason: caught.message, ...heldBy(caught) };
    throw caught;
  }
  return { outcome: "removed", kept };
}

/** The mounts a refusal named as why the copy stays, when it named any. */
function heldBy(caught: unknown): { mounts?: UnremovedMounts } {
  const named = caught instanceof FolderHoldsMount || caught instanceof CopyKeptThere;
  return named && caught.mounts ? { mounts: caught.mounts } : {};
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A kept file checked in the copy at `root` by the one check every reader
 * makes (`checkFile`); a file is never an article, so it never reads kept.
 */
export function checkKeptFile(file: CheckedFile, root: string | undefined): FileCheck {
  const check = checkFile({ kind: "file", project: "", startLine: 1, endLine: 1, ...file }, root);
  return { state: check.state === "kept" ? "unknown" : check.state, detail: check.detail };
}
