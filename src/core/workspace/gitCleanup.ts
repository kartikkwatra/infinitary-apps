import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { hostname, totalmem } from "node:os";
import { join } from "node:path";
import { holderAlive } from "../helper/lock";
import { removeLeftOverLocks } from "./gitLeftOverLocks";
import {
  BY_EACH_PACKS_INDEX,
  clearStoppedPacking,
  mergePacks,
  packLooseObjects,
  type RunGit,
} from "./gitPacking";

const HOUR_MS = 60 * 60 * 1000;

/**
 * How long after a failed cleanup of a project the next may start: an hour
 * after the first, twice as long after each one more in a row, and never
 * longer than a day, which is how long git itself holds its automatic cleanup
 * back after one that failed (`gc.logExpiry`).
 */
const FIRST_WAIT_MS = HOUR_MS;
const LONGEST_WAIT_MS = 24 * HOUR_MS;

/**
 * Git's automatic cleanup of each project's folder, as the app runs it.
 *
 * A `git fetch` left to itself starts `git maintenance run --auto` as its own
 * child and waits for that program's first part, a pass that locks every ref
 * in turn. Stopping that fetch at its time limit stops the pass with it
 * (`gitProcess.ts`), at times between making a lock and noting it for removal,
 * and the empty lock left behind fails every later cleanup (INF-14069). Git
 * also starts a failed cleanup over at each fetch. So a fetch the app makes
 * starts none (`git.ts`), and each one that ends well asks here instead.
 *
 * A project is named by its git folder, which all its working copies share.
 * A cleanup asked for while that project's last still runs, or too soon after
 * one that failed, is let go: the project's next fetch asks again. So is one
 * asked for while the cleanups are held (`hold`), when no other command the
 * app runs starts git's own either (`runGit` in `git.ts`).
 */
export class GitCleanups {
  private readonly running = new Set<string>();
  private readonly failed = new Map<string, { inARow: number; nextAt: number }>();
  private readonly holds = new Set<object>();

  constructor(
    private readonly options: {
      /** Runs one cleanup to its end, and rejects when it failed. */
      clean: (gitFolder: string) => Promise<void>;
      onFailure: (gitFolder: string, caught: unknown, waitMs: number) => void;
      now?: () => number;
    },
  ) {}

  /** Starts no cleanup in any project until the release it answers is called. */
  hold(): () => void {
    const held = {};
    this.holds.add(held);
    return () => {
      this.holds.delete(held);
    };
  }

  get held(): boolean {
    return this.holds.size > 0;
  }

  async ask(gitFolder: string): Promise<void> {
    if (this.held) return;
    const now = this.options.now ?? Date.now;
    const failed = this.failed.get(gitFolder);
    if (this.running.has(gitFolder) || (failed && now() < failed.nextAt)) return;
    this.running.add(gitFolder);
    try {
      await this.options.clean(gitFolder);
      this.failed.delete(gitFolder);
    } catch (caught) {
      const inARow = (failed?.inARow ?? 0) + 1;
      const waitMs = Math.min(FIRST_WAIT_MS * 2 ** (inARow - 1), LONGEST_WAIT_MS);
      this.failed.set(gitFolder, { inARow, nextAt: now() + waitMs });
      this.options.onFailure(gitFolder, caught, waitMs);
    } finally {
      this.running.delete(gitFolder);
    }
  }
}

/**
 * The jobs git's own `gc` stands for, as `git maintenance` names each alone,
 * all but its prune of working copies (`worktree-prune`) and its repack,
 * which the app does itself (`gitPacking.ts`).
 */
const GC_JOBS = ["commit-graph", "pack-refs", "reflog-expire", "rerere-gc"];
/** The jobs of `git maintenance` beside `gc` that delete objects, none of which the app starts (`gitPacking.ts`). */
const OBJECT_JOBS = ["geometric-repack", "loose-objects", "incremental-repack"];

const enabled = (value: boolean, tasks: readonly string[]): string[] =>
  tasks.flatMap((task) => ["-c", `maintenance.${task}.enabled=${value}`]);

/** The first git that reads `maintenance.strategy` for `--auto`, and whose `git maintenance` names each job of `gc`. */
const JOBS_BY_NAME_SINCE = 52;
/** The first git whose own default strategy is `geometric`, not `gc`. */
const GEOMETRIC_DEFAULT_SINCE = 54;

/** The y of a git 2.y; a version it cannot read counts as the oldest, whose options every later git still takes. */
function minorOf(said: string): number {
  const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(said) ?? [];
  if (Number(major) > 2) return Number.POSITIVE_INFINITY;
  return Number(minor ?? 0);
}

/** Reads one of the project's settings as git does, or `otherwise` where it has none. */
type Setting = (
  type: "bool" | "int" | "expiry-date" | undefined,
  name: string,
  otherwise: string,
) => Promise<string>;

/**
 * Cleans a project up as its own settings ask, in two passes.
 *
 * `git worktree add` makes its folder under `.git/worktrees` before the lock
 * that marks it as being made, and a prune between the two takes the empty
 * folder for a dead copy's, whatever its expiry, and fails the add
 * (INF-17856). So the prune runs in the queue every worktree command takes
 * (`queued`), and it runs there alone: packing can take many minutes, and in
 * the queue it held every start and close of the project's tasks (INF-21647).
 *
 * Git's `gc` does both, so it runs in neither pass. Where the project's
 * settings ask for it, as those of the git the app brings do, its jobs are
 * named one by one instead, under the limit `gc` keeps (`gc.auto`, where 0 or
 * less turns it off) and without those its settings keep `gc` from. A git too
 * old to name them all gets the commands its `gc --auto` would have run.
 *
 * The objects are packed by the app itself on every git (`gitPacking.ts`),
 * once git's own limits say so. Old objects nothing names are packed too, and
 * stay until git's own cleanup drops them.
 */
export async function cleanUp(
  gitFolder: string,
  {
    run,
    queued,
  }: {
    run: RunGit;
    /** Runs `prune` in the queue every worktree command of the project takes. */
    queued: (prune: () => Promise<void>) => Promise<void>;
  },
): Promise<void> {
  const setting: Setting = async (type, name, otherwise) =>
    (
      await run([
        "config",
        ...(type ? [`--type=${type}`] : []),
        `--default=${otherwise}`,
        "--get",
        name,
      ])
    ).trim();
  // Git reads this setting only where a command of its own starts the cleanup.
  if ((await setting("bool", "maintenance.auto", "true")) === "false") return;
  const minor = minorOf(await run(["version"]));
  const strategy =
    minor >= JOBS_BY_NAME_SINCE
      ? await setting(
          undefined,
          "maintenance.strategy",
          minor >= GEOMETRIC_DEFAULT_SINCE ? "geometric" : "gc",
        )
      : "gc";
  const limit = Number(await setting("int", "gc.auto", "6700"));
  const byDefault = String(strategy.toLowerCase() !== "geometric");
  const wantsGc =
    limit > 0 && (await setting("bool", "maintenance.gc.enabled", byDefault)) === "true";
  const named = minor >= JOBS_BY_NAME_SINCE;
  const leftOut = wantsGc ? await jobsGcLeavesOut(setting) : [];
  // Git allows no object there to be deleted, not even a second copy.
  const precious = (await setting("bool", "extensions.preciousObjects", "false")) === "true";

  // Before git 2.47 the cleanup puts itself in the background unless told not to, and says nothing of how it ended.
  const maintain = (settings: readonly string[]) =>
    run([
      ...BY_EACH_PACKS_INDEX,
      ...enabled(false, ["gc"]),
      ...settings,
      "-c",
      "gc.autoDetach=false",
      "maintenance",
      "run",
      "--auto",
      "--quiet",
    ]);
  const wantsMerges = async () => {
    for (const job of OBJECT_JOBS) {
      const byStrategy = String(job === "geometric-repack" && byDefault === "false");
      if ((await setting("bool", `maintenance.${job}.enabled`, byStrategy)) === "true") return true;
    }
    return false;
  };
  const byHand =
    wantsGc && !named ? await olderGc(gitFolder, { setting, limit, leftOut }) : undefined;

  await clearingLocks(gitFolder, async () => {
    await maintain([
      ...enabled(false, ["worktree-prune", ...OBJECT_JOBS]),
      ...(wantsGc && named
        ? enabled(
            true,
            GC_JOBS.filter((job) => !leftOut.includes(job)),
          )
        : []),
    ]);
    if (wantsGc && !precious) await dropStoppedWrites(gitFolder, setting);
    if (byHand)
      await holdingGcLock(gitFolder, async () => {
        for (const command of byHand.commands) await run([...BY_EACH_PACKS_INDEX, ...command]);
      });
  });
  // The prune of working copies needs nothing of the packing, so one that failed does not keep it from running.
  let failed: unknown;
  if (limit > 0 && !precious)
    await packObjects(gitFolder, {
      run,
      setting,
      minor,
      limit,
      merges: wantsGc || (await wantsMerges()),
    }).catch((caught: unknown) => {
      failed = caught;
    });
  await queued(() =>
    clearingLocks(gitFolder, async () => {
      await maintain([
        ...enabled(false, [...GC_JOBS, ...OBJECT_JOBS, "prefetch"]),
        ...(wantsGc && named ? enabled(true, ["worktree-prune"]) : []),
      ]);
      if (byHand) await run(byHand.prune);
    }),
  );
  if (failed) throw failed;
}

/** Runs one pass, and once more when it failed on locks a stopped git left. */
async function clearingLocks(gitFolder: string, pass: () => Promise<void>): Promise<void> {
  try {
    await pass();
  } catch (caught) {
    // Read only once a cleanup failed: a project with many branches has a file for each.
    const removed = await removeLeftOverLocks(gitFolder);
    if (removed.length === 0) throw caught;
    console.warn(
      `[workspace] cleaning up ${gitFolder}: removed ${removed.join(", ")}, left by a stopped git; trying again`,
    );
    await pass();
  }
}

/** The jobs of `GC_JOBS` that `git gc` leaves out by the project's settings, which the jobs named alone do not read. */
async function jobsGcLeavesOut(setting: Setting): Promise<string[]> {
  const off = async (name: string) => (await setting("bool", name, "true")) === "false";
  const packsNoRefs =
    (await setting(undefined, "gc.packRefs", "true")) === "notbare"
      ? (await setting("bool", "core.bare", "false")) === "true"
      : await off("gc.packRefs");
  return [
    ...(packsNoRefs ? ["pack-refs"] : []),
    ...((await off("gc.writeCommitGraph")) ? ["commit-graph"] : []),
  ];
}

/**
 * What `git gc --auto` runs where git cannot name its jobs apart, in its order
 * (`cmd_gc` in its `builtin/gc.c`), with its prune of working copies apart and
 * without its repack and prune of objects; undefined while it is not due.
 */
async function olderGc(
  gitFolder: string,
  { setting, limit, leftOut }: { setting: Setting; limit: number; leftOut: string[] },
): Promise<{ commands: string[][]; prune: string[] } | undefined> {
  if (
    !(await tooManyPacks(gitFolder, await packLimitOf(setting))) &&
    !(await tooManyLooseObjects(gitFolder, limit))
  )
    return undefined;
  const copyExpiry = await setting(undefined, "gc.worktreePruneExpire", "3.months.ago");
  const unless = (job: string, ...commands: string[][]) => (leftOut.includes(job) ? [] : commands);
  return {
    commands: [
      ...unless("pack-refs", ["pack-refs", "--all", "--prune"]),
      ["reflog", "expire", "--all"],
      ["rerere", "gc"],
      ...unless("commit-graph", ["commit-graph", "write", "--reachable", "--no-progress"]),
    ],
    prune: ["worktree", "prune", `--expire=${copyExpiry}`],
  };
}

const packLimitOf = async (setting: Setting) =>
  Number(await setting("int", "gc.autoPackLimit", "50"));

/**
 * Packs the project's loose objects once there are too many, and merges its
 * packs once there are too many of those, by git's own limits. Loose ones are
 * packed whether a branch names them or not: left loose, those alone would
 * make the cleanup due again at every fetch (INF-17710).
 *
 * It does nothing while another git cleans up there. No copy is at risk then
 * (`gitPacking.ts`), but git's own full cleanup fails, and starts over later,
 * when a loose file it has listed goes.
 */
async function packObjects(
  gitFolder: string,
  {
    run,
    setting,
    minor,
    limit,
    merges,
  }: { run: RunGit; setting: Setting; minor: number; limit: number; merges: boolean },
): Promise<void> {
  const packLimit = await packLimitOf(setting);
  const loose = () => tooManyLooseObjects(gitFolder, limit);
  const packs = async () => merges && (await tooManyPacks(gitFolder, packLimit));
  if (!(await loose()) && !(await packs())) return;
  await holdingGcLock(gitFolder, async () => {
    if (await anotherCleansUp(gitFolder)) return;
    await clearStoppedPacking(gitFolder);
    if (await loose()) await packLooseObjects(gitFolder, run);
    if (await packs())
      await mergePacks(gitFolder, run, {
        leftAlone: [
          ...(await packsLeftAlone(gitFolder, packLimit, run, setting)),
          ...(await unfinishedPacks(gitFolder)),
        ],
        minor,
      });
    // The git of an app that quit runs on, and makes the folder it writes to again once that is cleared.
    await clearStoppedPacking(gitFolder);
  });
}

/** About what git holds in memory for each object of a repack, in bytes (`estimate_repack_memory`). */
const REPACK_BYTES_PER_OBJECT = 170;

/**
 * The packs `gc --auto` keeps out of its repack: those of `gc.bigPackThreshold`
 * or more, or, without that setting, the largest one where repacking it would
 * take half the computer's memory (`need_to_gc`).
 */
async function packsLeftAlone(
  gitFolder: string,
  packLimit: number,
  run: RunGit,
  setting: Setting,
): Promise<string[]> {
  const folder = join(gitFolder, "objects", "pack");
  const names = new Set(await readdir(folder));
  const sizeOf = async (name: string) =>
    (await stat(join(folder, name)).catch(() => undefined))?.size ?? 0;
  const packs = await Promise.all(
    [...names]
      .filter((name) => name.endsWith(".pack") && !names.has(name.replace(/pack$/, "mtimes")))
      .map(async (name) => ({ name, size: await sizeOf(name) })),
  );
  const largest = packs.toSorted((a, b) => b.size - a.size).slice(0, 1);
  const threshold = Number(await setting("int", "gc.bigPackThreshold", "0"));
  if (threshold > 0) {
    const big = packs.filter(({ size }) => size >= threshold);
    return (big.length < packLimit ? big : largest).map(({ name }) => name);
  }
  const objects = Number(/^in-pack: (\d+)$/m.exec(await run(["count-objects", "-v"]))?.[1] ?? 0);
  const [largestPack] = largest;
  if (!largestPack) return [];
  const needed =
    largestPack.size +
    (await sizeOf(largestPack.name.replace(/pack$/, "idx"))) +
    objects * REPACK_BYTES_PER_OBJECT +
    Number(await setting("int", "core.deltaBaseCacheLimit", "96m")) +
    Number(await setting("int", "pack.deltaCacheSize", "256m"));
  return needed < totalmem() / 2 ? [] : [largestPack.name];
}

const DAY_MS = 24 * HOUR_MS;

/**
 * Removes what stopped gits left half-written among the objects, `tmp_` files
 * and folders older than `gc.pruneExpire`, as the `git prune` of `gc` does and
 * none of git's jobs named alone: a stopped fetch or repack leaves a pack of
 * up to the project's whole size (INF-14069 found 3.88 GiB in one). None
 * younger than a day goes, whatever the setting: unlike `gc` this runs after
 * every fetch, beside gits that may still be writing theirs.
 */
async function dropStoppedWrites(gitFolder: string, setting: Setting): Promise<void> {
  const objects = join(gitFolder, "objects");
  const namesIn = (folder: string) => readdir(folder).catch((): string[] => []);
  const folders = (await namesIn(objects)).filter((name) => /^([0-9a-f]{2}|pack)$/.test(name));
  const unfinished: string[] = [];
  for (const folder of [objects, ...folders.map((name) => join(objects, name))])
    for (const name of await namesIn(folder))
      if (name.startsWith("tmp_")) unfinished.push(join(folder, name));
  if (unfinished.length === 0) return;
  const expiry = Number(await setting("expiry-date", "gc.pruneExpire", "2.weeks.ago")) * 1000;
  const before = Math.min(expiry, Date.now() - DAY_MS);
  for (const path of unfinished) {
    const written = await stat(path).catch(() => undefined);
    if (!written || written.mtimeMs > before) continue;
    // As git's prune does: a file the app may not delete must not keep the project's copies from being pruned.
    await rm(path, { recursive: true, force: true }).catch((caught: unknown) =>
      console.warn(`[workspace] ${path}, left by a stopped git, stays: ${String(caught)}`),
    );
  }
}

/** What `git gc` keeps in a project's git folder while it runs, as the app does while it packs. */
export const GC_LOCK = "gc.pid";
/** What `git maintenance run` keeps there, around any cleanup it starts. */
export const MAINTENANCE_LOCK = "objects/maintenance.lock";
/** Ends the app's own `gc.pid`; git reads the process and the computer before it, and no further. */
const BY_THE_APP = " infinitary";

/** The age at which git takes a `gc.pid` as left by a `gc` that died, whatever it says. */
const LEFT_BEHIND_MS = 12 * HOUR_MS;

/** Whether a file is there that a cleanup under way may have written; an older one's has died. */
const isRecent = async (path: string): Promise<boolean> =>
  Date.now() - ((await stat(path).catch(() => undefined))?.mtimeMs ?? 0) < LEFT_BEHIND_MS;

/** The files of the packs that repacks under way there have yet to give a lasting name. */
async function unfinishedPacks(gitFolder: string): Promise<string[]> {
  const folder = join(gitFolder, "objects", "pack");
  const found: string[] = [];
  for (const name of await readdir(folder).catch((): string[] => []))
    if (name.startsWith(".tmp-") && (await isRecent(join(folder, name)))) found.push(name);
  return found;
}

/**
 * Whether git's own maintenance or a repack, which takes no lock, is under way
 * there, as far as a look can tell: one that writes its first pack, or starts
 * later, shows nothing yet.
 */
const anotherCleansUp = async (gitFolder: string): Promise<boolean> =>
  (await isRecent(join(gitFolder, MAINTENANCE_LOCK))) ||
  (await unfinishedPacks(gitFolder)).length > 0;

/**
 * Whether the cleanup that holds `lock`, one of the two above, may delete what
 * no ref names. Nothing the app runs under its own does, nor does what is still
 * running once the app quit.
 */
export const maySweepUnnamed = async (lock: string): Promise<boolean> =>
  (await isRecent(lock)) && !(await readFile(lock, "utf8").catch(() => "")).endsWith(BY_THE_APP);

/**
 * Whether a `gc.pid` is there that a cleanup which died left, by git's own
 * test (`lock_repo_for_gc` in its `builtin/gc.c`): it is too old, or names a
 * process of this computer that is gone.
 */
async function isLeftBehind(lock: string): Promise<boolean> {
  const found = await stat(lock).catch(() => undefined);
  // None there, so none to remove: another cleanup may take the lock the next moment.
  if (!found) return false;
  if (Date.now() - found.mtimeMs >= LEFT_BEHIND_MS) return true;
  const said = await readFile(lock, "utf8").catch(() => "");
  const [, pid, computer] = /^(\d+) (\S+)/.exec(said) ?? [];
  return computer === hostname() && !holderAlive(lock, Number(pid));
}

/**
 * Runs `work` under the lock `git gc` holds while it runs, and not at all
 * while another holds it, git's or another Infinitary's. By it a person's own
 * `gc` waits.
 */
async function holdingGcLock(gitFolder: string, work: () => Promise<void>): Promise<void> {
  const lock = join(gitFolder, GC_LOCK);
  if (await isLeftBehind(lock)) await rm(lock, { force: true });
  try {
    await writeFile(lock, `${process.pid} ${hostname()}${BY_THE_APP}`, { flag: "wx" });
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === "EEXIST") return;
    throw caught;
  }
  try {
    await work();
  } finally {
    await rm(lock, { force: true });
  }
}

/** Git's own test for too many packs (`too_many_packs` in its `builtin/gc.c`), where 0 or less turns it off. */
async function tooManyPacks(gitFolder: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const names = new Set(
    await readdir(join(gitFolder, "objects", "pack")).catch((): string[] => []),
  );
  const packs = [...names].filter(
    (name) => name.endsWith(".pack") && !names.has(name.replace(/pack$/, "keep")),
  );
  return packs.length > limit;
}

/**
 * Git's own test for too many loose objects (`too_many_loose_objects` in its
 * `builtin/gc.c`): one of the 256 folders stands for them all, and `limit` is
 * its `gc.auto`, where 0 or less turns the test off.
 */
export async function tooManyLooseObjects(gitFolder: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const names = await readdir(join(gitFolder, "objects", "17")).catch((): string[] => []);
  return names.filter((name) => /^[0-9a-f]+$/.test(name)).length > Math.ceil(limit / 256);
}
