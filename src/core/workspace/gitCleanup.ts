import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { hostname, totalmem } from "node:os";
import { join } from "node:path";
import { removeLeftOverLocks } from "./gitLeftOverLocks";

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
 * all but its prune of working copies (`worktree-prune`). Git 2.54's default
 * strategy names the same ones.
 */
const GC_JOBS = ["geometric-repack", "commit-graph", "pack-refs", "reflog-expire", "rerere-gc"];
const OTHER_JOBS = ["prefetch", "loose-objects", "incremental-repack"];

const enabled = (value: boolean, tasks: readonly string[]): string[] =>
  tasks.flatMap((task) => ["-c", `maintenance.${task}.enabled=${value}`]);

/** The first git whose `git maintenance` can merge packs without `gc`. */
const GEOMETRIC_REPACK_SINCE = 52;
/**
 * The first git whose `geometric-repack` can work in a partial clone: 2.52's
 * always fails there, and 2.53's can fetch what the clone left out.
 */
const GEOMETRIC_REPACK_PARTIAL_SINCE = 54;
/** The first git whose own default strategy is `geometric`, not `gc`. */
const GEOMETRIC_DEFAULT_SINCE = 54;
/** The first git with `repack --cruft`, and the first whose `gc` uses it unasked. */
const CRUFT_SINCE = 37;
const CRUFT_DEFAULT_SINCE = 41;
/** The first git whose `gc` reads `gc.maxCruftSize` and `gc.repackFilter`. */
const CRUFT_SIZE_AND_FILTER_SINCE = 43;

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
 * (`queued`), and it runs there alone: a repack can take many minutes, and in
 * the queue it held every start and close of the project's tasks (INF-21647).
 *
 * Git's `gc` does both, so it runs in neither pass. Where the project's
 * settings ask for it, as those of the git the app brings do, its jobs are
 * named one by one instead, under the limit `gc` keeps (`gc.auto`, where 0 or
 * less turns it off) and without those its settings keep `gc` from. A git too
 * old to merge packs by such a job gets the commands its `gc --auto` would
 * have run.
 */
export async function cleanUp(
  gitFolder: string,
  {
    run,
    queued,
  }: {
    /** Runs one git command on the project, and answers what it said. */
    run: (args: string[]) => Promise<string>;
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
    minor >= GEOMETRIC_REPACK_SINCE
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
  const partial = wantsGc && PROMISOR_SETTING.test(await run(["config", "--name-only", "--list"]));
  const named = minor >= (partial ? GEOMETRIC_REPACK_PARTIAL_SINCE : GEOMETRIC_REPACK_SINCE);
  const leftOut = wantsGc ? await jobsGcLeavesOut(setting) : [];

  // Before git 2.47 the cleanup puts itself in the background unless told not to, and says nothing of how it ended.
  const maintain = (settings: readonly string[]) =>
    run([
      ...enabled(false, ["gc"]),
      ...settings,
      "-c",
      "gc.autoDetach=false",
      "maintenance",
      "run",
      "--auto",
      "--quiet",
    ]);
  const byHand =
    wantsGc && !named
      ? await olderGc(gitFolder, { run, setting, minor, limit, partial, leftOut })
      : undefined;

  await clearingLocks(gitFolder, async () => {
    await maintain([
      ...enabled(false, ["worktree-prune"]),
      ...(wantsGc && named
        ? [
            ...enabled(
              true,
              GC_JOBS.filter((job) => !leftOut.includes(job)),
            ),
            "-c",
            `maintenance.geometric-repack.auto=${limit}`,
          ]
        : []),
    ]);
    if (wantsGc && named && !leftOut.includes("geometric-repack"))
      await dropStoppedWrites(gitFolder, setting);
    if (byHand)
      await holdingGcLock(gitFolder, async () => {
        for (const command of byHand.commands) await run(command);
      });
  });
  await queued(() =>
    clearingLocks(gitFolder, async () => {
      await maintain([
        ...enabled(false, [...GC_JOBS, ...OTHER_JOBS]),
        ...(wantsGc && named ? enabled(true, ["worktree-prune"]) : []),
      ]);
      if (byHand) await run(byHand.prune);
    }),
  );
  await packLeftLooseObjects(gitFolder, limit, run);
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

/** The names of the settings by which git takes a project for a partial clone, in lower case as git lists them. */
const PROMISOR_SETTING = /^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$/m;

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
    // Git refuses every repack that drops a pack there, and `gc` runs none.
    ...((await setting("bool", "extensions.preciousObjects", "false")) === "true"
      ? ["geometric-repack"]
      : []),
  ];
}

type OlderGc = {
  run: (args: string[]) => Promise<string>;
  setting: Setting;
  minor: number;
  limit: number;
  partial: boolean;
  leftOut: string[];
};

/**
 * What `git gc --auto` runs where git cannot merge packs by a job of its own,
 * in its order (`cmd_gc` in its `builtin/gc.c`), with its prune of working
 * copies apart; undefined while it is not due. Like it, too many packs become
 * one, and too many loose objects alone become one more pack.
 */
async function olderGc(
  gitFolder: string,
  { run, setting, minor, limit, partial, leftOut }: OlderGc,
): Promise<{ commands: string[][]; prune: string[] } | undefined> {
  const packLimit = Number(await setting("int", "gc.autoPackLimit", "50"));
  const manyPacks = await tooManyPacks(gitFolder, packLimit);
  if (!manyPacks && !(await tooManyLooseObjects(gitFolder, limit))) return undefined;
  const expiry = await setting(undefined, "gc.pruneExpire", "2.weeks.ago");
  const copyExpiry = await setting(undefined, "gc.worktreePruneExpire", "3.months.ago");
  const merge = async () => [
    ...(await mergeOptions(setting, minor, expiry)),
    ...(await packsLeftAlone(gitFolder, packLimit, run, setting)).map(
      (name) => `--keep-pack=${name}`,
    ),
  ];
  const unless = (job: string, ...commands: string[][]) => (leftOut.includes(job) ? [] : commands);
  return {
    commands: [
      ...unless("pack-refs", ["pack-refs", "--all", "--prune"]),
      ["reflog", "expire", "--all"],
      ...unless(
        "geometric-repack",
        [
          ...["repack", "-d", "-l", "--quiet"],
          ...(manyPacks ? await merge() : ["--no-write-bitmap-index"]),
        ],
        // Without the last option a prune of a partial clone fetches what the clone left out.
        ["prune", `--expire=${expiry}`, ...(partial ? ["--exclude-promisor-objects"] : [])],
      ),
      ["rerere", "gc"],
      ...unless("commit-graph", ["commit-graph", "write", "--reachable", "--no-progress"]),
    ],
    prune: ["worktree", "prune", `--expire=${copyExpiry}`],
  };
}

/** How `gc` has a repack of every pack treat the objects nothing names (`add_repack_all_option`). */
async function mergeOptions(setting: Setting, minor: number, expiry: string): Promise<string[]> {
  const cruft =
    minor >= CRUFT_SINCE &&
    (await setting("bool", "gc.cruftPacks", String(minor >= CRUFT_DEFAULT_SINCE))) === "true";
  const readsMore = minor >= CRUFT_SIZE_AND_FILTER_SINCE;
  const cruftSize = cruft && readsMore ? await setting("int", "gc.maxCruftSize", "0") : "0";
  const filter = readsMore ? await setting(undefined, "gc.repackFilter", "") : "";
  const filterTo = readsMore ? await setting(undefined, "gc.repackFilterTo", "") : "";
  return [
    ...(expiry === "now"
      ? ["-a"]
      : cruft
        ? [
            "--cruft",
            `--cruft-expiration=${expiry}`,
            ...(cruftSize === "0" ? [] : [`--max-cruft-size=${cruftSize}`]),
          ]
        : ["-A", `--unpack-unreachable=${expiry}`]),
    ...(filter ? [`--filter=${filter}`] : []),
    ...(filterTo ? [`--filter-to=${filterTo}`] : []),
  ];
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
  run: OlderGc["run"],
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

/** The age at which git takes a `gc.pid` as left by a `gc` that died. */
const GC_LOCK_LEFT_MS = 12 * HOUR_MS;

/**
 * Runs `work` under the lock `git gc` holds while it runs, and not at all
 * while another holds it. By it a person's own `gc` waits, and so does the
 * naming of saved work (`savedWorkRefs.ts`), which a `git prune` still running
 * from before a restart of the app could otherwise undo.
 */
async function holdingGcLock(gitFolder: string, work: () => Promise<void>): Promise<void> {
  const lock = join(gitFolder, "gc.pid");
  const held = await stat(lock).catch(() => undefined);
  if (held && Date.now() - held.mtimeMs >= GC_LOCK_LEFT_MS) await rm(lock, { force: true });
  try {
    await writeFile(lock, `${process.pid} ${hostname()}`, { flag: "wx" });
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

/**
 * Packs the loose objects a cleanup that ended well left behind, where no
 * `geometric-repack` ran, which packs them all: with the commands an older git
 * gets, and where the project's settings leave that job out. Those pack only
 * what a branch or a history still names, and keep every other loose object
 * for two weeks. Once those alone pass git's limit, each cleanup ends well,
 * changes nothing, and is due again at the next fetch (INF-17710). Git's own
 * day-long wait for this case is noted only by a cleanup git itself puts in
 * the background, never by one the app or `git maintenance` runs. Packing
 * keeps every object: the second command removes only loose copies a pack
 * holds, and the old ones go when git next repacks the whole project.
 */
async function packLeftLooseObjects(
  gitFolder: string,
  limit: number,
  run: (args: string[]) => Promise<string>,
): Promise<void> {
  if (!(await tooManyLooseObjects(gitFolder, limit))) return;
  await run(["maintenance", "run", "--task=loose-objects", "--quiet"]);
  await run(["prune-packed", "--quiet"]);
}
