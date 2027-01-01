import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { refuseMounts } from "../folderMounts";
import { KeyedTurns } from "../keyedTurns";
import { git } from "./git";
import { linkOutOf } from "./linkOut";
import { OPERATION_UNDER_WAY } from "./operationUnderWay";
import { repositoryAt } from "./taskClone";
import { taskCloneAt } from "./taskCloneFile";

/**
 * The warm worktree pool (scout fm3000-warm-worktree-pool-s1, captain's
 * board answer 2026-09-23: "Hybrid - Infinitary code, treehouse design"). A
 * closed task's working copy is not deleted: once its work is saved (the
 * kept ref, #270), it is reset clean - every tracked change and every
 * untracked or ignored file gone except `node_modules` - and parked here,
 * so the next task on the same repository starts from a tree whose
 * dependencies only need an incremental install instead of a full one.
 *
 * Treehouse's safety rules, not its binary:
 * - fail closed: a slot is handed out only when git proves it is a
 *   detached, pristine checkout of THIS repository, and no link in its
 *   dependency trees leads out of it; anything else is retired, never
 *   reused;
 * - anything on disk the pool cannot explain is retired, not trusted;
 * - stale git bookkeeping is pruned whenever a slot leaves.
 *
 * The filesystem is the state: a slot is a directory under
 * `<pool>/<repo key>/`, named `<parkedAtMs>-<id>` once it is proven clean,
 * or `returning-<id>` while its reset runs. Taking or parking one is a
 * `git worktree move` (a rename plus git's own bookkeeping), so a crash
 * leaves either the old or the new name, and boot finishes or retires
 * whatever it finds. A slot handed to a task's path keeps its commit on a
 * ref of its own until the task's branch switch (`HANDOVER_REF`), so a
 * quit between the two leaves a copy whose switch loses nothing, which the
 * task's next start takes back (`copyToTakeBack`).
 *
 * No repository waits for another's: each has a line of its own for the
 * moves in and out of its slots (`lines`), and the checks, which read a
 * whole tree, run outside it. What the repositories share is the limit on
 * idle slots, so a slot has one step at work on it at a time, whichever
 * repository's step that is (`alone`). The core is one process, so both are
 * kept in memory; there are no leases, PIDs or lock files.
 */

export type WorktreePoolOptions = {
  /** Idle slots kept per repository; the oldest beyond it are retired. */
  idlePerRepo?: number;
  idleTotal?: number;
  /** An idle slot unused this long is retired. */
  maxIdleAgeMs?: number;
};

/** A slot costs ~370 MB of real disk on the app's own repository (scout measurement). */
const IDLE_PER_REPO = 3;
const IDLE_TOTAL = 8;
const MAX_IDLE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const RETURNING_PREFIX = "returning-";

/** Dependency trees survive a return: the one thing the pool exists to keep. */
const KEPT_DIR = "node_modules";

/**
 * Set on a slot's commit as it leaves for a task's path, and dropped once
 * the task's branch is checked out (`dropHandoverMark`). The closed task's
 * branch is gone by then, and its kept ref can be missing too, as a move of
 * the first mate that carried only branches and tags leaves a project folder
 * (`savedWorkRefs.ts`), so this ref is what lets a quit's leftover prove its
 * switch loses no commit. Under
 * `refs/worktree/`, so it belongs to that one checkout: it moves with
 * `git worktree move`, goes with `git worktree prune`, and no other checkout
 * of the repository lists it.
 */
const HANDOVER_REF = "refs/worktree/infinitary/handed-over";

type IdleSlot = { dir: string; key: string; parkedAt: number };

export class WorktreePool {
  /**
   * The moves of each repository's trees, by its key, one at a time in the
   * order asked. A start reads its idle slots in this line, so it finds the
   * one a return ahead of it is parking.
   */
  private readonly lines = new KeyedTurns();
  /**
   * The checks of each repository's returned trees, by its key: a burst of
   * closes would otherwise walk every one of their dependency trees at once,
   * and hold every other file the app reads meanwhile. No start or close
   * waits here.
   */
  private readonly returnChecks = new KeyedTurns();
  /** The folders of the pool a step is at work on (`alone`). */
  private readonly taken = new Set<string>();
  /** Every step under way, for `settled`. */
  private readonly working = new Set<Promise<unknown>>();

  constructor(
    private readonly poolDir: string,
    /** Removes a directory the pool gives up on (rename into the trash, delete in the background). */
    private readonly discard: (dir: string) => Promise<void>,
    private readonly options: WorktreePoolOptions = {},
  ) {}

  /**
   * Moves a warm slot of `repoDir`'s repository to `target` and answers
   * true, or false when none is idle (the caller creates a new tree). The
   * slot arrives detached on whatever commit it was parked at, marked
   * (`HANDOVER_REF`); the caller checks the task branch out on the dispatch
   * base and then drops the mark.
   */
  acquire(repoDir: string, target: string): Promise<boolean> {
    return this.track(this.takeWarm(repoDir, target));
  }

  private async takeWarm(repoDir: string, target: string): Promise<boolean> {
    const common = await commonDir(repoDir).catch(() => null);
    if (!common) return false;
    const key = repoKey(common);
    for (const slot of await this.lines.run(key, async () => this.idleSlots(key))) {
      if (await this.alone(slot.dir, () => this.handOver(slot, common, repoDir, target)))
        return true;
    }
    return false;
  }

  /** Moves `slot` to `target`, or retires it and answers false when the next task may not have it. */
  private async handOver(
    slot: IdleSlot,
    common: string,
    repoDir: string,
    target: string,
  ): Promise<boolean> {
    if (Date.now() - slot.parkedAt > this.maxIdleAgeMs || !(await isReusable(slot.dir, common))) {
      await this.retire(slot.dir);
      return false;
    }
    try {
      await mkdir(dirname(target), { recursive: true });
      // Before the move: a quit between the two leaves a marked slot here,
      // which the next acquire marks again.
      await git(slot.dir, ["update-ref", HANDOVER_REF, "HEAD"]);
      await this.lines.run(slot.key, () => git(repoDir, ["worktree", "move", slot.dir, target]));
    } catch (caught) {
      console.warn(`[worktree-pool] could not take ${slot.dir}:`, caught);
      if (existsSync(slot.dir)) await this.retire(slot.dir);
      return false;
    }
    // The move may have waited minutes in line since the check above, and a
    // program the last task left running can write to the tree meanwhile.
    // Nothing waits between this check and the caller's branch switch. The
    // check above still comes first, so that a quit right after the move
    // leaves the task's path a tree its next start can take back.
    if (await isReusable(target, common)) return true;
    await this.retire(target);
    return false;
  }

  /**
   * Takes a closed task's tree into the pool instead of deleting it, and
   * answers whether it did. The caller has already saved (or deliberately
   * discarded) the work the tree holds. Only the fast part runs here - the
   * tree is detached so its branch can be deleted, and moved out of the
   * task's path - so a settle waits on a rename, as it did with the trash;
   * the reset runs in the background. False leaves the tree where it was,
   * its branch still checked out.
   */
  park(cwd: string, repoDir: string): Promise<boolean> {
    return this.track(this.takeIn(cwd, repoDir));
  }

  private async takeIn(cwd: string, repoDir: string): Promise<boolean> {
    try {
      const common = await commonDir(repoDir);
      const key = repoKey(common);
      await this.lines.run(key, async () => {
        await assertCheckoutOf(cwd, common);
        const staging = join(this.poolDir, key, `${RETURNING_PREFIX}${slotId()}`);
        const branch = await git(cwd, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => null);
        // Detaching keeps every file as it is; it only frees the branch.
        await git(cwd, ["checkout", "--quiet", "--detach"]);
        try {
          await mkdir(dirname(staging), { recursive: true });
          await git(repoDir, ["worktree", "move", cwd, staging]);
        } catch (refused) {
          // Windows refuses the move while a program is in the tree, which
          // then stays as it was: naming its branch again touches no file.
          if (branch) await git(cwd, ["symbolic-ref", "HEAD", branch]).catch(() => {});
          throw refused;
        }
        // Begun while the line is still held, so the boot's sweep, which
        // reads the folder in this line, never begins the same return again.
        this.inBackground(staging, () => this.finishReturn(staging));
      });
      return true;
    } catch (caught) {
      console.warn(`[worktree-pool] could not park ${cwd}:`, caught);
      return false;
    }
  }

  /**
   * Boot: finishes the returns a quit interrupted and applies the budget
   * and age limit to what is idle. Anything under the pool that is not a
   * slot of its own is retired. Never throws.
   */
  sweep(): Promise<void> {
    return this.track(this.sweepAll());
  }

  private async sweepAll(): Promise<void> {
    let keys: string[];
    try {
      keys = readdirSync(this.poolDir);
    } catch {
      return;
    }
    await Promise.all(
      keys.map((key) => this.lines.run(key, async () => this.sweepRepository(key))),
    );
    this.enforceBudget();
  }

  private sweepRepository(key: string): void {
    const folder = join(this.poolDir, key);
    let entries: string[];
    try {
      entries = readdirSync(folder);
    } catch {
      // A stray file where a repository's directory belongs.
      this.inBackground(folder, () => this.retire(folder));
      return;
    }
    for (const entry of entries) {
      const dir = join(folder, entry);
      if (entry.startsWith(RETURNING_PREFIX)) this.inBackground(dir, () => this.finishReturn(dir));
      else if (parkedAt(entry) === null) this.inBackground(dir, () => this.retire(dir));
    }
  }

  /** Resolves once every step begun so far, and every background step those began, has finished. */
  async settled(): Promise<void> {
    while (this.working.size > 0) await Promise.allSettled([...this.working]);
  }

  /** The idle slots of every repository, for tests and the budget. */
  idle(): string[] {
    return this.allIdleSlots().map((slot) => slot.dir);
  }

  /**
   * The slow half of a return: everything but the dependency tree goes,
   * then the slot is proven pristine and renamed idle - or retired. What is
   * written after that check, a start's own checks find (`handOver`).
   */
  private async finishReturn(staging: string): Promise<void> {
    const key = basename(dirname(staging));
    try {
      // Reset and clean both reach into a mounted disk; the retire below refuses it too, so it stays.
      await refuseMounts(staging);
      const common = await ownCheckout(staging);
      await git(staging, ["reset", "--hard", "--quiet"]);
      // -x: ignored files go too (build output, .env, reports from the last
      // task); -e keeps every node_modules, at any depth, out of the clean.
      await git(staging, ["clean", "-ffdxq", "-e", KEPT_DIR]);
      // The next task reads this tree's HEAD log as its own, to tell the
      // commits it made from the ones it only checked out (`unmergedWork`,
      // #1600); the task before it already had its work saved. Only this
      // tree's log goes: a linked worktree's HEAD log is its own.
      await git(staging, ["reflog", "expire", "--expire=all", "--expire-unreachable=all", "HEAD"]);
      if (!(await this.returnChecks.run(key, () => isReusable(staging, common)))) {
        await this.retire(staging);
        return;
      }
      await this.lines.run(key, async () => {
        const idle = join(dirname(staging), `${Date.now()}-${slotId()}`);
        // Its new name is there before git has finished the move.
        await this.alone(idle, () => git(repoOf(common), ["worktree", "move", staging, idle]));
        this.enforceBudget();
      });
    } catch (caught) {
      console.warn(`[worktree-pool] could not reset ${staging}:`, caught);
      await this.retire(staging);
    }
  }

  /**
   * Newest first, per repository and across all; everything past a limit
   * goes. A slot another step has is on its way out of the pool or into it,
   * so it is neither counted nor retired here; one on its way in applies the
   * limits itself. Chosen and taken with no wait between, so no start can
   * have a slot this retires. Retiring waits for its repository's git, which
   * the return that calls this may not.
   */
  private enforceBudget(): void {
    const now = Date.now();
    const perRepo = new Map<string, number>();
    let total = 0;
    for (const slot of this.allIdleSlots()) {
      if (this.taken.has(slot.dir)) continue;
      const count = perRepo.get(slot.key) ?? 0;
      const over =
        now - slot.parkedAt > this.maxIdleAgeMs ||
        count >= (this.options.idlePerRepo ?? IDLE_PER_REPO) ||
        total >= (this.options.idleTotal ?? IDLE_TOTAL);
      if (over) {
        this.inBackground(slot.dir, () => this.retire(slot.dir));
        continue;
      }
      perRepo.set(slot.key, count + 1);
      total += 1;
    }
  }

  /**
   * A slot leaves the pool for good: out of its path in one rename (the
   * caller's discard), then git forgets the worktree. Never throws.
   */
  private async retire(dir: string): Promise<void> {
    const common = await commonDir(dir).catch(() => null);
    await this.discard(dir).catch((caught) => {
      console.warn(`[worktree-pool] could not retire ${dir}:`, caught);
    });
    if (common) await git(repoOf(common), ["worktree", "prune"]).catch(() => {});
  }

  private idleSlots(key: string): IdleSlot[] {
    let entries: string[];
    try {
      entries = readdirSync(join(this.poolDir, key));
    } catch {
      return [];
    }
    return entries
      .map((entry) => ({ dir: join(this.poolDir, key, entry), key, parkedAt: parkedAt(entry) }))
      .filter((slot): slot is IdleSlot => slot.parkedAt !== null)
      .sort((a, b) => b.parkedAt - a.parkedAt);
  }

  private allIdleSlots(): IdleSlot[] {
    let keys: string[];
    try {
      keys = readdirSync(this.poolDir);
    } catch {
      return [];
    }
    return keys.flatMap((key) => this.idleSlots(key)).sort((a, b) => b.parkedAt - a.parkedAt);
  }

  private get maxIdleAgeMs(): number {
    return this.options.maxIdleAgeMs ?? MAX_IDLE_AGE_MS;
  }

  /**
   * Runs `step` with the folder `dir` of the pool to itself, or answers
   * undefined at once when another step has it. The folder is taken before
   * this returns, so a caller that chose it since its last wait has it.
   */
  private async alone<T>(dir: string, step: () => Promise<T>): Promise<T | undefined> {
    if (this.taken.has(dir)) return undefined;
    this.taken.add(dir);
    try {
      return await step();
    } finally {
      this.taken.delete(dir);
    }
  }

  private inBackground(dir: string, step: () => Promise<void>): void {
    void this.track(this.alone(dir, step));
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const done = () => this.working.delete(work);
    this.working.add(work);
    work.then(done, done);
    return work;
  }
}

/**
 * Whether the next task may have a slot: pristine, with dependency trees that
 * stay inside it, since an install writes and deletes through a link that
 * leaves it (`linkOutOf`). Asked once a return is reset and again at the
 * hand-out, before and after its move, so a slot parked by a version that did
 * not ask is covered too. A start's own leftover copy (`copyToTakeBack`) is
 * not asked: a repository may track such a link, and refusing its copy there
 * would block that task for good.
 */
async function isReusable(dir: string, common: string): Promise<boolean> {
  if (!(await isPristineSlot(dir, common))) return false;
  try {
    return (await linkOutOf(dir)) === null;
  } catch {
    return false;
  }
}

/**
 * Whether a slot is as a park leaves it: the root of its own checkout, of the
 * expected repository, detached (no task branch rides along), and holding
 * nothing but dependency trees - no change, no untracked or ignored file.
 * `read` compares the files with another index, `missing` lets a tracked
 * file be absent and `branch` stands in for detached (`copyToTakeBack`).
 */
export async function isPristineSlot(
  dir: string,
  common: string,
  read: { env?: NodeJS.ProcessEnv; missing?: boolean; branch?: string } = {},
): Promise<boolean> {
  try {
    await assertCheckoutOf(dir, common);
    // One status answers both questions: the branch header says whether HEAD
    // is detached, and the entries are everything the tree holds. Untracked
    // and ignored files are asked for explicitly, so a repository that hides
    // them in its config cannot make a dirty slot read as clean. `matching`
    // stops at a folder a pattern ignores, where git's own way reads every
    // file of a dependency tree to say the same.
    const status = await git(
      dir,
      ["status", "--porcelain=v2", "--branch", "--ignored=matching", "--untracked-files=normal"],
      { env: read.env },
    );
    const lines = status.split("\n").filter(Boolean);
    // Detached, as a parked slot must be: no task branch rides along. A cut
    // `git worktree add -b` asks for the branch it set instead.
    if (!lines.includes(`# branch.head ${read.branch ?? "(detached)"}`)) return false;
    return lines
      .filter((line) => !line.startsWith("# "))
      .every((line) => isKeptDependencyTree(line) || (read.missing && isMissingFile(line)));
  } catch {
    return false;
  }
}

/**
 * Whether a copy at a task's own path that is not on the task's branch can
 * be switched to it with nothing lost, as a start a quit cut short between
 * the copy's arrival and its branch switch leaves it: a pristine slot of
 * `repoDir`'s repository (`isPristineSlot`), with no git operation waiting
 * to be finished in it, on a commit a ref holds. Its `source` is "pool"
 * when the pool handed it over (`HANDOVER_REF` on its commit), "new" for
 * any other such copy. A copy with no index, as a quit between a seed's
 * clone and the clone's `git reset` leaves one (`WorktreeSeeds.addDetached`),
 * is `unindexed`: git reads its every file as untracked, so its files are
 * compared with its commit through a scratch index instead, a file the
 * clone had not reached yet counting as nothing lost, and the copy is left
 * as it was (`finishIndex` writes its index). With `branch`, only such a
 * copy already on `branch` qualifies, as a quit inside `git worktree add -b`
 * leaves one: git points its HEAD at the new branch before the checkout
 * writes its files and index, and a commit no ref but `branch` holds is
 * the copy's own. Null for anything else - a copy git cannot read
 * included - which the caller refuses to reuse.
 */
export async function copyToTakeBack(
  dir: string,
  repoDir: string,
  branch?: string,
): Promise<{ source: "pool" | "new"; unindexed: boolean } | null> {
  let scratch: string | undefined;
  try {
    const common = await commonDir(repoDir);
    await assertCheckoutOf(dir, common);
    const [index, ...operations] = (
      await git(dir, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
        ...OPERATION_UNDER_WAY.flatMap((name) => ["--git-path", name]),
      ])
    ).split("\n");
    if (!index) return null;
    const found = await Promise.all([index, ...operations.filter(Boolean)].map(isThere));
    if (found.slice(1).includes(true)) return null;
    const unindexed = !found[0];
    if (branch && !unindexed) return null;
    let env: NodeJS.ProcessEnv | undefined;
    if (unindexed) {
      scratch = await mkdtemp(join(tmpdir(), "infinitary-take-back-"));
      env = { GIT_INDEX_FILE: join(scratch, "index") };
      await git(dir, ["read-tree", "HEAD"], { env });
    }
    if (!(await isPristineSlot(dir, common, { env, missing: unindexed, branch }))) return null;
    // A commit made on the detached copy is on no ref, and the switch would
    // drop it; one made on `branch` is the copy's own work, held by no other ref.
    const held = (await git(dir, ["for-each-ref", "--contains", "HEAD", "--format=%(refname)"]))
      .split("\n")
      .some((ref) => ref && !(branch && ref === `refs/heads/${branch}`));
    if (!held) return null;
    const marked = await git(dir, [
      "for-each-ref",
      "--points-at",
      "HEAD",
      "--format=%(refname)",
      HANDOVER_REF,
    ]);
    return { source: marked ? "pool" : "new", unindexed };
  } catch {
    return null;
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Writes the index of a copy taken back without one (`copyToTakeBack`)
 * from its commit, touching no file, then writes each tracked file the
 * clone had not reached; `checkout-index` without `--force` overwrites no
 * file already there; the cut git's marks go first (`clearCutMarks`).
 */
export async function finishIndex(dir: string): Promise<void> {
  await clearCutMarks(dir);
  await git(dir, ["reset", "--quiet"]);
  await git(dir, ["checkout-index", "--all", "--quiet"]);
}

/**
 * Removes what a git cut while making the copy at `dir` left in its git
 * folder: the `index.lock` that would fail the next index write, and the
 * `locked` mark `git worktree add` keeps until its checkout ends, which
 * keeps `git worktree prune` from forgetting the copy once it is discarded,
 * so no new copy could be added at its path. Only for a copy taken back
 * with no index (`copyToTakeBack`): neither then belongs to a git still at
 * work, since the start that made the copy ended with the quit.
 */
export async function clearCutMarks(dir: string): Promise<void> {
  const [own, lock] = (
    await git(dir, [
      "rev-parse",
      "--path-format=absolute",
      "--absolute-git-dir",
      "--git-path",
      "index.lock",
    ])
  ).split("\n");
  if (lock) await rm(lock, { force: true });
  // Only a linked copy's own folder holds a `locked` mark; a repository's main folder never does.
  if (own && (await commonDir(dir)) !== (await realpath(own)))
    await rm(join(own, "locked"), { force: true });
}

/** Whether git reads the copy at `dir` as having no index; false when git cannot read it. */
export async function indexMissing(dir: string): Promise<boolean> {
  try {
    return !(await isThere(
      await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"]),
    ));
  } catch {
    return false;
  }
}

/**
 * Whether a copy of `repoDir`'s repository at `dir` is detached on exactly
 * the commit `branch` points at, with no git operation waiting to be
 * finished in it: what a crewmate's own `git checkout <sha>` of its branch's
 * commit leaves, so checking the branch out again changes no file and loses
 * no commit. Edits are the caller's to read. False for anything else, a copy
 * git cannot read included.
 */
export async function detachedOnBranch(
  dir: string,
  repoDir: string,
  branch: string,
): Promise<boolean> {
  try {
    const own = taskCloneAt(dir)
      ? await commonDir(await repositoryAt(dir))
      : await ownCheckout(dir);
    if (own !== (await commonDir(repoDir))) return false;
    if ((await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])) !== "HEAD") return false;
    const head = await git(dir, ["rev-parse", "HEAD"]);
    const tip = await git(repoDir, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}^{commit}`,
    ]);
    if (!tip || head !== tip) return false;
    const operations = await git(dir, [
      "rev-parse",
      "--path-format=absolute",
      ...OPERATION_UNDER_WAY.flatMap((name) => ["--git-path", name]),
    ]);
    const found = await Promise.all(
      operations
        .split("\n")
        .filter(Boolean)
        .map((path) =>
          access(path).then(
            () => true,
            () => false,
          ),
        ),
    );
    return !found.includes(true);
  } catch {
    return false;
  }
}

/** Takes the handover mark off a copy now on its task's branch (`HANDOVER_REF`); a copy without one is left as it is. */
export async function dropHandoverMark(dir: string): Promise<void> {
  await git(dir, ["update-ref", "-d", HANDOVER_REF]);
}

function isThere(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** `1 .D ...`: a tracked file gone from the tree, its index entry unchanged. */
function isMissingFile(line: string): boolean {
  return line.startsWith("1 .D ");
}

/**
 * `! node_modules/` or `! packages/x/node_modules/` - an ignored dependency
 * tree - or `! node_modules/dep/`, a part of one, which git lists by itself
 * when the project ignores what the folder holds and not the folder.
 */
function isKeptDependencyTree(line: string): boolean {
  return line.startsWith("! ") && line.slice(2).split("/").includes(KEPT_DIR);
}

/** The repository's shared git directory, resolved: one pool per repository. */
export async function commonDir(dir: string): Promise<string> {
  const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return realpathSync(common);
}

/**
 * The repository `dir` is the root of a checkout of, as its shared git
 * directory - or a refusal when it is not the root of its own checkout:
 * `git -C` walks up to any enclosing repository, and resetting THAT one
 * would destroy someone else's work. One git process answers both.
 */
export async function ownCheckout(dir: string): Promise<string> {
  const [top, common] = (
    await git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"])
  ).split("\n");
  if (!top || !common || realpathSync(top) !== realpathSync(dir)) {
    throw new Error(`${dir} is not a checkout of its own`);
  }
  return realpathSync(common);
}

async function assertCheckoutOf(dir: string, common: string): Promise<void> {
  if ((await ownCheckout(dir)) !== common) {
    throw new Error(`${dir} belongs to another repository`);
  }
}

/** Where git commands about the whole repository run: its main checkout, or the bare directory. */
export function repoOf(common: string): string {
  return basename(common) === ".git" ? dirname(common) : common;
}

export function repoKey(common: string): string {
  return createHash("sha256").update(resolve(common)).digest("hex").slice(0, 16);
}

function slotId(): string {
  return randomUUID().slice(0, 8);
}

/** The park time an idle slot's name carries, or null for anything else. */
function parkedAt(name: string): number | null {
  const match = /^(\d{13})-[0-9a-f]{8}$/.exec(name);
  return match ? Number(match[1]) : null;
}
