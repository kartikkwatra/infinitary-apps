import { randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { hostPlatform } from "../platform";

/** Runs one git command on the project, and answers what it said. */
export type RunGit = (
  args: string[],
  options?: { input?: string; env?: Record<string, string> },
) => Promise<string>;

/*
 * How the app packs a project's objects, and the only place it removes any.
 *
 * No git command that deletes an object runs here, nor one of git's jobs that
 * runs one: not `repack -d`, `prune-packed`, `prune` or `gc`, nor
 * `maintenance`'s `geometric-repack`, `loose-objects` or `incremental-repack`.
 * Each deletes a copy because some pack holds the object too, and takes every
 * pack it can read for a lasting one. The first pack of a full `git repack` is
 * read under a temporary name for as long as its second half takes, minutes in
 * a large project, and goes with that repack when it fails or is stopped. No
 * lock says so, and no look beforehand is enough, since such a repack can
 * start at any moment. Deleting on the word of such a pack lost every commit
 * that was only loose (INF-24269).
 *
 * So a copy goes only once a pack written here, under a lasting name and on
 * disk, was read back and holds it. Whatever another cleanup does then, that
 * pack stays: git's `.keep` beside it holds every other git off it until the
 * copies it replaces are gone.
 */

/** Marks a pack's `.keep` as this file's own, to be taken away again. */
// i18n-exempt: a mark in a file of git's, compared as it stands
const KEEP_NOTE = "infinitary: until the copies this pack replaces are gone\n";
/** Git's own `prune` and `dropStoppedWrites` clear a `tmp_` name, should no later cleanup here come. */
const STAGED = "tmp_infinitary_";
/** As many as git's `loose-objects` job packs at once, so that a stop loses little work. */
const LOOSE_IN_ONE_PACK = 50_000;

/**
 * As many as one merge takes, by the bytes of their indexes, since the app holds
 * all their names in memory: a million objects or so, 40 MB of names. A project
 * whose fetches bring much twice had 21 million listed in 1,063 packs.
 */
const INDEXES_IN_ONE_MERGE = 28_000_000;

/** The first git with `pack-objects --stdin-packs`. */
const STDIN_PACKS_SINCE = 32;

/**
 * Has git read each pack by its own index, and none by the one index over all of
 * them (`multi-pack-index`): git before 2.56 takes an object for lost where that
 * one names a pack that is gone, though another holds it.
 */
export const BY_EACH_PACKS_INDEX = ["-c", "core.multiPackIndex=false"];
/** How far ahead of now a new pack is dated until the packs it replaces are gone. */
const AHEAD_MS = 24 * 60 * 60 * 1000;

const namesIn = (folder: string) => readdir(folder).catch((): string[] => []);

/** Packs every loose object there is now, named by a branch or not. */
export async function packLooseObjects(gitFolder: string, run: RunGit): Promise<void> {
  const objects = join(gitFolder, "objects");
  const loose: { name: string; path: string }[] = [];
  for (const folder of await namesIn(objects))
    if (/^[0-9a-f]{2}$/.test(folder))
      for (const rest of await namesIn(join(objects, folder)))
        if (/^([0-9a-f]{38}|[0-9a-f]{62})$/.test(rest))
          loose.push({ name: `${folder}${rest}\n`, path: join(objects, folder, rest) });
  for (let at = 0; at < loose.length; at += LOOSE_IN_ONE_PACK) {
    const batch = loose.slice(at, at + LOOSE_IN_ONE_PACK);
    await replace(gitFolder, run, {
      objects: batch.map(({ name }) => name).join(""),
      copies: batch.map(({ path }) => [path]),
    });
  }
}

/**
 * Merges packs until each left is at least twice as large as all smaller ones
 * together, as git's `repack --geometric=2` does, so that a large one is
 * written again only once as much has gathered beside it. A pack someone
 * marked `.keep`, one of `leftAlone` and git's own packs of old unnamed
 * objects (`.mtimes`, whose ages a merge would lose) stay as they are.
 */
export async function mergePacks(
  gitFolder: string,
  run: RunGit,
  {
    leftAlone,
    minor,
    inOneMerge = INDEXES_IN_ONE_MERGE,
  }: { leftAlone: readonly string[]; minor: number; inOneMerge?: number },
): Promise<void> {
  const folder = join(gitFolder, "objects", "pack");
  const names = new Set(await namesIn(folder));
  const packs = await Promise.all(
    [...names]
      .filter((name) => /-([0-9a-f]{40}|[0-9a-f]{64})\.idx$/.test(name))
      .map((name) => name.slice(0, -".idx".length))
      .filter(
        (name) =>
          names.has(`${name}.pack`) &&
          !names.has(`${name}.keep`) &&
          !names.has(`${name}.mtimes`) &&
          !leftAlone.includes(`${name}.pack`),
      )
      .map(async (name) => ({ name, size: (await stat(join(folder, `${name}.idx`))).size })),
  );
  // Handed whole packs, git looks through their folders for names to pack like files together by,
  // which made one merge a third smaller. In a partial clone some gits fetch what it lacks for that.
  const partial = [...names].some((name) => name.endsWith(".promisor"));
  const whole = minor >= STDIN_PACKS_SINCE && !partial;
  // A partial clone's git takes what it cannot find for left out only where a `.promisor` pack names it.
  for (const promisor of [false, true]) {
    const smallestFirst = packs
      .filter(({ name }) => names.has(`${name}.promisor`) === promisor)
      .toSorted((a, b) => a.size - b.size);
    let merged = 0;
    let smaller = 0;
    for (const [at, { size }] of smallestFirst.entries()) {
      if (at > 0 && size < 2 * smaller) merged = at + 1;
      smaller += size;
    }
    const groups: string[][] = [];
    let held = inOneMerge;
    for (const { name, size } of smallestFirst.slice(0, merged)) {
      held += size;
      if (held > inOneMerge) {
        groups.push([]);
        held = size;
      }
      groups.at(-1)?.push(name);
    }
    for (const group of groups) {
      if (group.length < 2) continue;
      const old: string[] = [];
      let objects = "";
      for (const name of group) {
        const listed = await namesListed(join(folder, `${name}.idx`));
        if (listed === undefined) continue;
        old.push(name);
        objects += listed;
      }
      if (old.length < 2) continue;
      await replace(gitFolder, run, {
        objects,
        ...(whole && { packs: old.map((name) => `${name}.pack\n`).join("") }),
        // Git reads no index without its pack. The other way round, a stop between the two would
        // leave a pack that no cleanup knows for a leftover.
        copies: old.map((name) =>
          ["pack", "idx", "rev", "bitmap", "promisor"].map((kind) =>
            join(folder, `${name}.${kind}`),
          ),
        ),
        promisor,
      });
    }
  }
}

/** The objects a pack's index lists, one a line; undefined for an index older than the kind git has written since 2008. */
async function namesListed(path: string): Promise<string | undefined> {
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(8 + 256 * 4);
    await file.read(head, 0, head.length, 0);
    if (head.readUInt32BE(0) !== 0xff744f63 || head.readUInt32BE(4) !== 2) return undefined;
    const width = (/([0-9a-f]+)\.idx$/.exec(path)?.[1]?.length ?? 0) / 2;
    let left = head.readUInt32BE(head.length - 4);
    let lines = "";
    // A little at a time: this runs on the app's own thread, and an index can list millions.
    for (let at = head.length; left > 0; ) {
      const some = Buffer.alloc(Math.min(left, 10_000) * width);
      const { bytesRead } = await file.read(some, 0, some.length, at);
      if (bytesRead < some.length) throw new Error(`${path} ends early`);
      lines += some.toString("hex").replace(new RegExp(`.{${2 * width}}`, "g"), "$&\n");
      at += some.length;
      left -= some.length / width;
    }
    return lines;
  } finally {
    await file.close();
  }
}

/**
 * Writes `objects` into a new pack, and removes the old `copies` only once
 * that pack is in place. A stop, a full disk or a failure at any step before
 * leaves every copy, and one after it only copies too many, which the next
 * merge drops. A copy that comes meanwhile is on no list here, and stays.
 */
async function replace(
  gitFolder: string,
  run: RunGit,
  {
    objects,
    packs,
    copies,
    promisor = false,
  }: {
    /** Their names, one a line. */
    objects: string;
    /** The packs that hold them all and nothing else, one a line, where git is to read them whole. */
    packs?: string;
    /** The files of each copy, in the order they go. */
    copies: string[][];
    promisor?: boolean;
  },
): Promise<void> {
  const folder = join(gitFolder, "objects", "pack");
  const staged = await mkdtemp(join(folder, STAGED));
  const marked: string[] = [];
  try {
    const into = join(staged, "pack");
    await mkdir(into);
    await run(
      [
        // Written through to disk even where the person's settings leave that out.
        ...["-c", "core.fsync=pack,pack-metadata", "-c", "core.fsyncMethod=fsync"],
        ...BY_EACH_PACKS_INDEX,
        ...["pack-objects", "--quiet", "--delta-base-offset", "--index-version=2"],
        ...(packs === undefined ? [] : ["--stdin-packs"]),
        join(into, "pack"),
      ],
      {
        input: packs ?? objects,
        // Git writes its unfinished files where it would add objects. After a quit it runs on, and
        // what it left in the project's own folder no later cleanup could tell from another git's.
        env: {
          GIT_OBJECT_DIRECTORY: staged,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted(join(gitFolder, "objects")),
        },
      },
    );
    const files = await readdir(into);
    const written = files.flatMap((file) => {
      if (!file.endsWith(".idx")) return [];
      const name = file.slice(0, -".idx".length);
      return [{ name, as: nameOfItsOwn(name) }];
    });
    // Reads every object back out of the pack, and checks each against its name, a sum of its content.
    await run(["verify-pack", ...written.map(({ name }) => join(into, `${name}.idx`))]);
    // Asks a git that sees no other pack and no loose object, and may fetch none: one before 2.44
    // reads no `GIT_NO_LAZY_FETCH`, and would ask a partial clone's server for what the pack lacks.
    const told = await run(["cat-file", "--batch-check="], {
      input: objects,
      env: {
        GIT_OBJECT_DIRECTORY: staged,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: "",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: "none",
      },
    });
    const missing = told.match(/ missing$/gm)?.length ?? 0;
    if (missing > 0) throw new Error(`the new pack lacks ${missing} objects; nothing was removed`);

    // Of two packs with one object a `multi-pack-index` names the newer, and `git multi-pack-index
    // expire` deletes the other. One written now, read once the old packs are gone, has to name this.
    const ahead = new Date(Date.now() + AHEAD_MS);
    for (const { name, as } of written) {
      await utimes(join(into, `${name}.pack`), ahead, ahead);
      marked.push(as);
      await writeFile(join(folder, `${as}.keep`), KEEP_NOTE);
      if (!promisor) continue;
      await writeFile(join(into, `${name}.promisor`), "");
      files.push(`${name}.promisor`);
    }
    // The index last: with it git starts to read the pack.
    for (const kind of ["pack", "rev", "promisor", "idx"])
      for (const { name, as } of written)
        if (files.includes(`${name}.${kind}`))
          await rename(join(into, `${name}.${kind}`), join(folder, `${as}.${kind}`));
    await syncFolder(folder);

    const packsGo = copies.some((copy) => copy.length > 1);
    if (packsGo) await dropIndexOfPacks(folder);
    let stuck = 0;
    for (const copy of copies) {
      try {
        for (const path of copy) await rm(path, { force: true });
      } catch {
        stuck += 1;
      }
    }
    // One written meanwhile names packs that are gone.
    if (packsGo) await dropIndexOfPacks(folder);
    // Git counts an unnamed object's age from its pack's, which so is never older than the copy's was.
    const now = new Date();
    for (const { as } of written) await utimes(join(folder, `${as}.pack`), now, now);
    // Said as a failure, so that the wait after one keeps each fetch from packing them again.
    if (stuck > 0) throw new Error(`${stuck} packed objects or packs could not be removed`);
  } finally {
    for (const name of marked) await unmark(folder, name);
    await rm(staged, { recursive: true, force: true });
  }
}

/**
 * A pack's name that none had before, in the form git gives them. Git names
 * one by its content, so a pack of the same objects that a cleanup which
 * failed left would have the same name. A `git repack -d` that listed that one
 * then passes over its objects for our `.keep`, and still deletes it.
 */
const nameOfItsOwn = (gits: string): string => {
  const length = gits.length - "pack-".length;
  return `pack-${randomBytes(length / 2).toString("hex")}`;
};

/** A folder as git reads one from a list of them, whose separator its own name may hold. */
const quoted = (folder: string): string => `"${folder.replace(/["\\]/g, "\\$&")}"`;

/** Removes the one index over all packs, which git reads before each pack's own, and does without. */
async function dropIndexOfPacks(folder: string): Promise<void> {
  for (const name of await namesIn(folder))
    if (/^multi-pack-index($|-|\.d$)/.test(name))
      await rm(join(folder, name), { recursive: true, force: true });
}

/** Has the disk keep the names in a folder, which Windows does by itself and opens no folder for. */
async function syncFolder(folder: string): Promise<void> {
  if (hostPlatform() === "win32") return;
  const opened = await open(folder, "r");
  try {
    await opened.sync();
  } finally {
    await opened.close();
  }
}

/** Gives a pack of ours back to git, or clears its files where a stop left it without its index, so that no git ever read it. */
async function unmark(folder: string, name: string): Promise<void> {
  const files = (await namesIn(folder)).filter((file) => file.startsWith(`${name}.`));
  const read = files.includes(`${name}.idx`);
  for (const file of files)
    if (!read || file === `${name}.keep`) await rm(join(folder, file), { force: true });
}

/**
 * Clears what an app stopped midway left. The workplaces go first: an app that
 * still runs, though it lost git's `gc.pid` lock, then fails before it places
 * the index of a pack whose other files go here.
 */
export async function clearStoppedPacking(gitFolder: string): Promise<void> {
  const folder = join(gitFolder, "objects", "pack");
  const names = await namesIn(folder);
  for (const name of names)
    if (name.startsWith(STAGED)) await rm(join(folder, name), { recursive: true, force: true });
  for (const name of names)
    if (name.endsWith(".keep")) {
      const said = await readFile(join(folder, name), "utf8").catch(() => "");
      if (said === KEEP_NOTE) await unmark(folder, name.slice(0, -".keep".length));
    }
}
