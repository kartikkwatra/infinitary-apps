import { batchBranchName, batchNameOfBranch, keptBatchBranchName } from "@shared/batchBranchName";
import { mergingAt, type OpenBatch } from "@shared/batches";
import {
  BATCH_NAME_FILES_SHOWN,
  type BatchBranchRules,
  type BatchNameFiles,
  type BatchNameLeaving,
} from "@shared/batchNames";
import * as m from "@shared/i18n/messages.generated";
import { hostTakesBatches, type RepoPolicyPatch, type RepoView } from "@shared/repos";
import { resolvedWorkBranch } from "@shared/workingBranch";
import type { Forge } from "../forge";
import { branchesWhereProjectLives } from "../workspace/branchWhereProjectLives";
import { gitFailure } from "../workspace/git";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { branchesNamed } from "./leftovers";
import { readProjectNameFiles } from "./nameFiles";
import {
  type AddingTask,
  filesFound,
  lackingFiles,
  type NameFilesOn,
  type NamesNow,
  namesAsked,
  namesTaken,
  removal,
  waitState,
} from "./nameRules";

/** How often the files and branches a waiting or leaving name depends on are read again. */
export const NAMES_READ_MS = 10 * 60_000;
/** How soon a reading that failed is tried again. */
const NAMES_RETRY_MS = 60_000;

/** The crew tasks a change of names files, as the home files, steers and withdraws them. */
export type NameTasks = {
  /** File the task that adds `name` beside `before`, or hand the open one `task` the new name. */
  add: (
    repo: RepoView,
    names: { before: string; name: string },
    files: readonly NameFilesOn[],
    task?: string,
  ) => { id: string; key: string };
  /** File the task that takes `name` out, now that `inUse` is in every rule beside it. */
  remove: (
    repo: RepoView,
    names: { name: string; inUse: string },
    files: readonly NameFilesOn[],
  ) => { id: string; key: string };
  /** Close a task nobody needs now; one already closed stays as it is. */
  withdraw: (taskId: string) => void;
  stands: (taskId: string) => AddingTask;
};

/** What saving a name found, kept until it is saved. */
type Look = { before: string; name: string; files: NameFilesOn[] };

/**
 * A project's change from one batch branch name to another (docs/forge.md, "A new name waits for
 * the checks"). It decides when the name in use moves: at once where no file names it or the
 * person said to use the new one now, and otherwise only as a new batch forms on a base whose
 * check files all hold both. `RepoRegistry` keeps what it says; the rules are `nameRules.ts`.
 */
export class BatchNames {
  /** Each project's last reading by the tick, in memory alone: after a restart it reads again. */
  private readonly readAt = new Map<string, { at: number; of: string }>();
  private readonly running = new Set<string>();

  constructor(
    private readonly options: {
      repos: Pick<RepoRegistry, "get" | "list" | "recordBatchNames">;
      forgeFor: (repo: RepoView) => Pick<Forge, "defaultBranch">;
      tasks: NameTasks;
      now: () => number;
      read?: typeof readProjectNameFiles;
      branches?: typeof branchesWhereProjectLives;
    },
  ) {}

  /** What the project's files say of its name in use, for the choice Settings offers before `name` is saved. */
  async files(repoId: string, name: string): Promise<BatchNameFiles> {
    const repo = this.repo(repoId);
    const look = await this.look(repo, name);
    const checks = filesFound(look.files, ({ checksOld }) => checksOld);
    const others = filesFound(look.files, ({ othersOld }) => othersOld);
    return {
      before: look.before,
      checks: checks.slice(0, BATCH_NAME_FILES_SHOWN),
      others: others.slice(0, BATCH_NAME_FILES_SHOWN),
      checksCount: checks.length,
      othersCount: others.length,
      known: known(look),
    };
  }

  /**
   * Read what a patch's batch branch name needs, refusing it in words where the files name the
   * one in use and the patch does not say how to go on. The answer saves it; the caller saves the
   * rest of the patch first, so a refusal of either changes nothing.
   */
  async prepare(
    repoId: string,
    changes: Pick<RepoPolicyPatch, "batchBranch" | "batchBranchRules">,
  ): Promise<() => Promise<RepoView>> {
    const name = nameOf(changes.batchBranch);
    const { batchBranchRules: how } = changes;
    let look = await this.asked(repoId, name, how);
    return async () => {
      // A batch may have taken the waiting name while the files were read: read for the one in use now.
      while (look && look.before !== batchBranchName(this.repo(repoId)))
        look = await this.asked(repoId, name, how);
      return this.save(repoId, name, how, look);
    };
  }

  private async asked(
    repoId: string,
    name: string,
    how: BatchBranchRules | undefined,
  ): Promise<Look | undefined> {
    const repo = this.repo(repoId);
    if (name === batchBranchName(repo)) return undefined;
    // Use it now waits for nothing, so files that cannot be read never hold it back.
    if (how === "use-now") return this.look(repo, name).catch(() => undefined);
    const look = await this.look(repo, name);
    if (!found(look) || known(look) || how) return look;
    const paths = filesFound(look.files, ({ checksOld }) => checksOld).map(
      // i18n-exempt: as the refusal below
      ({ path, branch }) => (branch ? `${path} on ${branch}` : path),
    );
    // i18n-exempt: Settings asks before it saves, so only the first mate and a window from before the choice read this
    const files = paths.length ? "check file" : "file";
    const count = paths.length || filesFound(look.files, ({ othersOld }) => othersOld).length;
    throw new Error(
      `${count} ${files}${count === 1 ? "" : "s"} of this project still name${count === 1 ? "s" : ""} ${look.before}${paths.length ? ` (${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ", ..." : ""})` : ""}, so its checks may not run on a batch under ${name}. Nothing was saved. Pass batchBranchRules "add-first" to have a crewmate add ${name} beside it while batches keep ${look.before}, or "use-now" only where the captain chose to use it now.`,
    );
  }

  /** Written in one turn of the event loop, so a batch forming meanwhile reads all of it or none. */
  private save(
    repoId: string,
    name: string,
    how: BatchBranchRules | undefined,
    look: Look | undefined,
  ): RepoView {
    const repo = this.repo(repoId);
    const names = namesNow(repo);
    const at = this.options.now();
    const ready = look !== undefined && known(look);
    const changed =
      look === undefined
        ? how === "use-now" && name !== names.inUse
          ? { how, listed: {}, ready: false }
          : undefined
        : found(look)
          ? { how: how ?? "add-first", listed: listedIn(look.files), ready }
          : undefined;
    const next = namesAsked(names, { name, at, ...(changed ? { found: changed } : {}) });
    const { wait } = next;
    if (wait?.state === "adding" && look) {
      const open = this.adding(wait.task?.id) === "open";
      wait.lacking = lackingFiles(look.files);
      // The same name saved again leaves its open task as it is: nothing about its work changed.
      if (!open || names.wait?.name !== name)
        wait.task = this.options.tasks.add(
          repo,
          { before: look.before, name },
          look.files,
          open ? wait.task?.id : undefined,
        );
    }
    this.options.repos.recordBatchNames(repoId, next);
    const still = tasksNamed(next);
    for (const task of tasksNamed(names)) if (!still.has(task)) this.options.tasks.withdraw(task);
    this.readAt.delete(repoId);
    return this.repo(repoId);
  }

  /**
   * What a new batch's base says of the name that waits, read before the batch takes a branch.
   * The answer names the branch in the same turn as the batch is recorded, from the names as they
   * are then, so a Keep or another name pressed meanwhile stands. A failed read keeps the name in use.
   */
  async forBatch(repo: RepoView, base: string): Promise<() => string> {
    const { wait, inUse } = namesNow(this.options.repos.get(repo.id) ?? repo);
    const files =
      wait &&
      (await this.read(repo, inUse, wait.name, wait.listed, base).catch((caught: unknown) => {
        console.warn(
          `[batches] ${repo.name}: the next batch keeps ${inUse}, since its check files could not be read: ${gitFailure(caught)}`,
        );
        return undefined;
      }));
    return () => {
      const current = this.options.repos.get(repo.id);
      const names = namesNow(current ?? repo);
      const same =
        names.inUse === inUse && names.wait?.name === wait?.name && names.wait?.at === wait?.at;
      if (!files || !current || !names.wait || !same) return names.inUse;
      const { state } = waitState(this.adding(names.wait.task?.id), files, names.wait.listed);
      if (state !== "ready") return names.inUse;
      const taken = namesTaken(names, this.options.now());
      this.options.repos.recordBatchNames(repo.id, taken);
      this.readAt.delete(repo.id);
      return taken.inUse;
    };
  }

  /** A batch merged: once it was one of the name in use and its checks passed, the names before it may leave. */
  merged(repoId: string, open: OpenBatch, declaredPassed: boolean): void {
    const repo = this.options.repos.get(repoId);
    if (!repo?.batchNames?.leaving?.length || declaredPassed || !mergingAt(open)) return;
    const names = namesNow(repo);
    if (batchNameOfBranch(open.branch) !== names.inUse) return;
    this.options.repos.recordBatchNames(repoId, {
      ...names,
      leaving: names.leaving?.map((entry) => ({ ...entry, merged: true as const })) ?? [],
    });
    this.readAt.delete(repoId);
  }

  /** Follow every change of names: its tasks, its files and, once it may, the old name's removal. */
  async sweep(): Promise<void> {
    await Promise.all(
      this.options.repos
        .list()
        .filter((repo) => repo.batchNames && !this.running.has(repo.id))
        .map(async (repo) => {
          this.running.add(repo.id);
          try {
            await this.follow(repo);
          } catch (caught) {
            const last = this.readAt.get(repo.id);
            if (last) last.at = this.options.now() - NAMES_READ_MS + NAMES_RETRY_MS;
            console.warn(
              `[batches] ${repo.name}: following its batch branch name: ${gitFailure(caught)}`,
            );
          } finally {
            this.running.delete(repo.id);
          }
        }),
    );
  }

  private async follow(repo: RepoView): Promise<void> {
    this.dropClosedRemovals(repo.id);
    const { wait, leaving = [], inUse } = namesNow(this.repo(repo.id));
    const leaves = leaving.filter((entry) => entry.merged && !entry.task);
    if (!wait && !leaves.length) return;
    const standing = this.adding(wait?.task?.id);
    // A task that closed is read for at once; everything else at most each `NAMES_READ_MS`.
    const of = JSON.stringify([wait?.name, wait?.at, standing, inUse, leaves.map((l) => l.name)]);
    const last = this.readAt.get(repo.id);
    const now = this.options.now();
    if (last?.of === of && now - last.at < NAMES_READ_MS) return;
    this.readAt.set(repo.id, { at: now, of });
    if (wait) {
      if (standing === "closed") this.stand(repo.id, wait.at, { state: "closed" });
      const files = await this.read(repo, inUse, wait.name, wait.listed);
      const names = namesNow(this.repo(repo.id));
      if (names.inUse !== inUse) return;
      const { state, lacking } = waitState(this.adding(wait.task?.id), files, wait.listed);
      this.stand(repo.id, wait.at, { state, lacking });
      return;
    }
    const branches = await (this.options.branches ?? branchesWhereProjectLives)(repo.path);
    for (const entry of leaves) await this.takeOut(repo, entry, inUse, branches);
  }

  /** Save where the wait asked at `at` stands, if it still is the project's. */
  private stand(
    repoId: string,
    at: number,
    found: Pick<NonNullable<NamesNow["wait"]>, "state" | "lacking">,
  ): void {
    const names = namesNow(this.repo(repoId));
    if (names.wait?.at !== at) return;
    this.options.repos.recordBatchNames(repoId, { ...names, wait: { ...names.wait, ...found } });
  }

  private async takeOut(
    repo: RepoView,
    entry: BatchNameLeaving,
    inUse: string,
    branches: readonly string[],
  ): Promise<void> {
    const files = await this.read(repo, entry.name, inUse);
    const current = this.repo(repo.id);
    const names = namesNow(current);
    const still = names.leaving?.find(({ name, at }) => name === entry.name && at === entry.at);
    if (names.inUse !== inUse || !still) return;
    const answer = removal(names, still, {
      // Another project of this home may live at the same address.
      batches: this.options.repos
        .list()
        .filter(({ origin }) => origin === repo.origin)
        .flatMap(({ batch }) => branchesNamed(batch)),
      branches,
      files,
      adding: this.adding(still.adding) === "open",
    });
    if (answer === "waits") return;
    const rest = names.leaving?.filter((one) => one !== still) ?? [];
    if (answer === "gone")
      return this.options.repos.recordBatchNames(repo.id, { ...names, leaving: rest });
    const checks = filesFound(files, ({ checksOld }) => checksOld).length;
    const task = this.options.tasks.remove(current, { name: still.name, inUse }, files);
    this.options.repos.recordBatchNames(repo.id, {
      ...names,
      leaving: [...rest, { ...still, task: { ...task, checks } }],
    });
  }

  /** A removal that closed, merged or not, ends what the project keeps of that name. */
  private dropClosedRemovals(repoId: string): void {
    const names = namesNow(this.repo(repoId));
    const leaving = names.leaving?.filter(
      ({ task }) => !task || this.options.tasks.stands(task.id) === "open",
    );
    if (leaving?.length !== names.leaving?.length)
      this.options.repos.recordBatchNames(repoId, { ...names, leaving: leaving ?? [] });
  }

  private adding(taskId: string | undefined): AddingTask {
    return taskId === undefined ? "none" : this.options.tasks.stands(taskId);
  }

  private async look(repo: RepoView, name: string): Promise<Look> {
    const before = batchBranchName(repo);
    // Batches never run there, so no check can be tied to one.
    if (!repo.origin || !hostTakesBatches(repo.host) || name === before)
      return { before, name, files: [] };
    try {
      return { before, name, files: await this.read(repo, before, name) };
    } catch (caught) {
      console.warn(
        `[batches] ${repo.name}: reading which files name ${before}: ${gitFailure(caught)}`,
      );
      throw new Error(m.settingsProjectsBatchBranchFilesUnread({ before }));
    }
  }

  private async read(
    repo: RepoView,
    before: string,
    name: string,
    listed?: NonNullable<NamesNow["wait"]>["listed"],
    at?: string,
  ): Promise<NameFilesOn[]> {
    const defaultBranch = await this.options.forgeFor(repo).defaultBranch();
    const into = await resolvedWorkBranch(repo.workingBranch, async () => defaultBranch);
    return (this.options.read ?? readProjectNameFiles)({
      repoDir: repo.path,
      remote: repo.origin ?? undefined,
      into,
      defaultBranch,
      before,
      name,
      ...(at ? { at } : {}),
      ...(listed ? { listed } : {}),
    });
  }

  private repo(repoId: string): RepoView {
    const repo = this.options.repos.get(repoId);
    if (!repo) throw new Error("That project is no longer here.");
    return repo;
  }
}

/** A patch's name as a batch's branch starts with it: null, and the app's own, follow the app. */
function nameOf(batchBranch: string | null | undefined): string {
  const kept = keptBatchBranchName(batchBranch ?? "");
  return batchBranchName(kept ? { batchBranch: kept } : {});
}

function namesNow(repo: RepoView): NamesNow {
  return structuredClone({ inUse: batchBranchName(repo), ...repo.batchNames });
}

function found({ files }: Look): boolean {
  return files.some(({ checksOld, othersOld }) => checksOld.length > 0 || othersOld.length > 0);
}

/** Every check file that names the name in use holds the new one too, and there is one. */
function known({ files }: Look): boolean {
  return files.some(({ checksOld }) => checksOld.length > 0) && !lackingFiles(files).length;
}

function listedIn(files: readonly NameFilesOn[]): Record<string, string[]> {
  return Object.fromEntries(files.map(({ branch, checksOld }) => [branch, [...checksOld]]));
}

function tasksNamed({ wait, leaving = [] }: NamesNow): Set<string> {
  const ids = [wait?.task?.id, ...leaving.flatMap(({ adding, task }) => [adding, task?.id])];
  return new Set(ids.filter((id) => id !== undefined));
}
