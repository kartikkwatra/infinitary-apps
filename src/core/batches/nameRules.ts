import type {
  BatchBranchRules,
  BatchNameFile,
  BatchNameLeaving,
  BatchNames,
  BatchNameWait,
  BatchNameWaitState,
} from "@shared/batchNames";

/**
 * The rules of a project's change from one batch branch name to another (docs/forge.md, "A new
 * name waits for the checks"), each a plain answer from what was read, so
 * `batchNames.bounded.test.ts` runs them through every order of events.
 */

/** The name in use, with what waits and what is leaving. */
export type NamesNow = { inUse: string } & BatchNames;

/**
 * One branch's files as read: which name the name in use, which the other one, and which listed
 * ones are there. Every reading holds the branch batches go into first, then the host's default
 * one where that is another.
 */
export type NameFilesOn = {
  branch: string;
  commit: string;
  /** Check files that name the old name, and check files that name the new one. */
  checksOld: readonly string[];
  checksNew: readonly string[];
  /** Files that check nothing and name the old name. */
  othersOld: readonly string[];
  /** Of the check files asked about, the ones still there. */
  there: readonly string[];
};

/** Where the task that adds a name stands; `none` where no task was filed. */
export type AddingTask = "open" | "merged" | "closed" | "none";

/** The files `pick` finds on each branch, each on the default branch named with it. */
function filesOn(
  files: readonly NameFilesOn[],
  pick: (on: NameFilesOn) => Iterable<string>,
): BatchNameFile[] {
  return files.flatMap((on, index) =>
    [...new Set(pick(on))].sort().map((path) => (index ? { path, branch: on.branch } : { path })),
  );
}

/** The files `pick` finds, once each: the default branch's copy only where the other branch's is not found. */
export function filesFound(
  files: readonly NameFilesOn[],
  pick: (on: NameFilesOn) => readonly string[],
): BatchNameFile[] {
  const [into] = files;
  const first = new Set(into ? pick(into) : []);
  return filesOn(files, (on) =>
    on === into ? first : pick(on).filter((path) => !first.has(path)),
  );
}

/** The check files that name the old name, or were listed for it, and lack the new one, on each branch. */
export function lackingFiles(
  files: readonly NameFilesOn[],
  listed: BatchNameWait["listed"] = {},
): BatchNameFile[] {
  return filesOn(files, ({ branch, checksOld, checksNew, there }) => {
    const asked = (listed[branch] ?? []).filter((path) => there.includes(path));
    return [...checksOld, ...asked].filter((path) => !checksNew.includes(path));
  });
}

/**
 * Where a waiting name stands. Files that check nothing cannot say a rule was changed, so with no
 * check file listed only the task's own merge ends the wait.
 */
export function waitState(
  task: AddingTask,
  files: readonly NameFilesOn[],
  listed: BatchNameWait["listed"],
): { state: BatchNameWaitState; lacking: BatchNameFile[] } {
  const lacking = lackingFiles(files, listed);
  const checks =
    Object.values(listed).some((paths) => paths.length > 0) ||
    files.some(({ checksOld }) => checksOld.length > 0);
  const state =
    !lacking.length && (checks || task === "merged")
      ? "ready"
      : task === "open"
        ? "adding"
        : task === "closed"
          ? "closed"
          : "short";
  return { state, lacking };
}

/** Whether nothing is left to say, so the project keeps no record of a change. */
function settled({ inUse, wait, leaving }: NamesNow): NamesNow {
  return { inUse, ...(wait ? { wait } : {}), ...(leaving?.length ? { leaving } : {}) };
}

/** The names left once `name` is in use: never `name` itself, and the one it replaces where files held it. */
function leavingWith(
  names: NamesNow,
  name: string,
  left: BatchNameLeaving | undefined,
): BatchNameLeaving[] {
  const earlier = (names.leaving ?? [])
    .filter((entry) => entry.name !== name && entry.name !== left?.name)
    // Another name is in use now, which no merged batch has shown yet.
    .map(({ merged: _merged, ...entry }) => entry);
  return left ? [...earlier, left] : earlier;
}

/** A name that is chosen again is no longer leaving; its removal is withdrawn by the caller. */
function kept(names: NamesNow, name: string): BatchNameLeaving[] {
  return (names.leaving ?? []).map((entry) => {
    if (entry.name !== name) return entry;
    const { task: _task, ...rest } = entry;
    return rest;
  });
}

/** What saving `name` asks of the project, as read before it is kept. */
export type NameAsked = {
  name: string;
  at: number;
  /** Absent where no file names the name in use; there is nothing to add then. */
  found?: {
    how: BatchBranchRules;
    listed: BatchNameWait["listed"];
    /** Where the new name stands with no task yet. */
    ready: boolean;
  };
};

/** The project's names once `asked` is saved. The name in use moves only where nothing waits on a file or the person said to use it now. */
export function namesAsked(names: NamesNow, asked: NameAsked): NamesNow {
  const { name, at, found } = asked;
  const { wait, ...rest } = names;
  if (name === names.inUse) return settled({ ...rest, leaving: kept(names, name) });
  if (!found) return settled({ inUse: name, leaving: leavingWith(names, name, undefined) });
  if (found.how === "use-now")
    return settled({
      inUse: name,
      leaving: leavingWith(names, name, {
        name: names.inUse,
        at,
        ...(wait?.name === name && wait.task ? { adding: wait.task.id } : {}),
      }),
    });
  return settled({
    ...rest,
    leaving: kept(names, name),
    wait: {
      name,
      at,
      listed: found.listed,
      state: found.ready ? "ready" : "adding",
      ...(wait?.task && !found.ready ? { task: wait.task } : {}),
    },
  });
}

/** The project's names once a new batch takes the waiting name, which its base was read to allow. */
export function namesTaken(names: NamesNow, at: number): NamesNow {
  const { wait } = names;
  if (!wait) return names;
  return settled({
    inUse: wait.name,
    leaving: leavingWith(names, wait.name, {
      name: names.inUse,
      at,
      ...(wait.task ? { adding: wait.task.id } : {}),
    }),
  });
}

/** What was read to judge whether a name may come out. */
export type RemovalFacts = {
  /** The branches of this home's own batches, open or being pushed. */
  batches: readonly string[];
  /** Every branch where the project lives. */
  branches: readonly string[];
  /** The files, with the leaving name as the old one and the name in use as the new. */
  files: readonly NameFilesOn[];
  /** The task that added the name in use is still open. */
  adding: boolean;
};

/**
 * Whether a leaving name may come out of the rules now: a batch under the name in use merged with
 * its checks, nothing waits, no batch and no branch still has the name, and every check file that
 * holds it holds the name in use too. `gone` where no file names it any more.
 */
export function removal(
  names: NamesNow,
  leaving: BatchNameLeaving,
  facts: RemovalFacts,
): "due" | "gone" | "waits" {
  if (!leaving.merged || leaving.task || names.wait || facts.adding) return "waits";
  if (leaving.name === names.inUse) return "waits";
  // `acme/batch-1a2b3c4d` starts with a leaving `acme/` and is a batch of the name in use.
  const under = (branch: string) =>
    branch.startsWith(leaving.name) &&
    !(names.inUse.startsWith(leaving.name) && branch.startsWith(names.inUse));
  if ([...facts.batches, ...facts.branches].some(under)) return "waits";
  if (!facts.files.some(({ checksOld, othersOld }) => checksOld.length || othersOld.length))
    return "gone";
  return lackingFiles(facts.files).length ? "waits" : "due";
}
