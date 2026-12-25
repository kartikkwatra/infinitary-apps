import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { mergeApproval } from "../../../tests/helpers/mergeApproval";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import type { AppDatabase } from "../storage/db";
import type { MergeAuthorization, TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { seedProject } from "../workspace/seedProject";
import { WorkspaceService } from "../workspace/workspaceService";
import { ownChangeLines } from "./ownChangeLines";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The slowest history chains real git for 5.5 s at its fastest (docs/test-cohorts/own-change-lines.md).
vi.setConfig({ testTimeout: 30_000 });

// Intent (INF-17151, the captain on a stacked change's merge card that showed +46,749 lines
// for its own 133: "so many lines??"): a merge card counts a change's lines from the nearest
// version under it that a merge approval of another task in its project covers, standing or
// spent by its merge, or that the change's own record says it started on, while that version
// holds all the change took from the default branch. With no such version it counts from the
// batch the change was rebuilt on, or from where it left the default branch.
// Bounded check: every history below against every pair of states of the two versions under the
// change, read on this computer and on another one through its own working copy.

/** What each version adds, a power of two each, so a count names which of them it holds. */
const LINES = { first: 1, second: 2, own: 4, batch: 8, main: 16 } as const;

/** How a version under the change stands, and whether the change is counted from it. */
const STATES = {
  "approved at this version": true,
  "approved earlier and repaired to this version": true,
  "approved behind the task's approval of another pull request": true,
  "approved and merged": true,
  "not approved, named by the change's record as where it started": true,
  "pushed without an approval": false,
  "approval withdrawn": false,
  "approval ended by other work": false,
  "approval replaced by a newer card": false,
  "approved as an earlier version of the change itself": false,
  "approved in another project": false,
} as const;
type State = keyof typeof STATES;
const EVERY_STATE = Object.keys(STATES) as State[];

type History = { first: string; second: string; head: string; batches: string[] };
type Commit = (name: keyof typeof LINES, on: string, merging?: string) => Promise<string>;

/** Each history's commits, and the lines counted when neither, one or both versions count. */
const HISTORIES: Record<
  string,
  {
    make: (commit: Commit, main: { old: string; now: string }) => Promise<History>;
    neither: number;
    first: number;
    second: number;
    /** Several where git may name either of two versions on separate lines first. */
    both: number[];
  }
> = {
  "the change on the second version, on the first": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", first);
      return { first, second, head: await commit("own", second), batches: [] };
    },
    neither: 7,
    first: 6,
    second: 4,
    both: [4],
  },
  "neither version under the change": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", first);
      return { first, second, head: await commit("own", main.old), batches: [] };
    },
    neither: 4,
    first: 4,
    second: 4,
    both: [4],
  },
  "newer main taken in after both versions": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", first);
      return { first, second, head: await commit("own", second, main.now), batches: [] };
    },
    neither: 7,
    first: 7,
    second: 7,
    both: [7],
  },
  "newer main taken in between the versions": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", first, main.now);
      return { first, second, head: await commit("own", second), batches: [] };
    },
    neither: 7,
    first: 7,
    second: 4,
    both: [4],
  },
  "both versions on the batch the change was rebuilt on": {
    make: async (commit, main) => {
      const batch = await commit("batch", main.old);
      const first = await commit("first", batch);
      const second = await commit("second", first);
      return { first, second, head: await commit("own", second), batches: [batch] };
    },
    neither: 7,
    first: 6,
    second: 4,
    both: [4],
  },
  "the batch the change was rebuilt on above both versions": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", first);
      const batch = await commit("batch", second);
      return { first, second, head: await commit("own", batch), batches: [batch] };
    },
    neither: 4,
    first: 4,
    second: 4,
    both: [4],
  },
  "the versions on separate lines, joined under the change": {
    make: async (commit, main) => {
      const first = await commit("first", main.old);
      const second = await commit("second", main.old);
      return { first, second, head: await commit("own", first, second), batches: [] };
    },
    neither: 7,
    first: 6,
    second: 5,
    both: [5, 6],
  },
};

/** The project where it lives with `make`'s history pushed, and this computer's clone of it. */
async function project(make: (typeof HISTORIES)[string]["make"]) {
  const root = scratchDir("infinitary-own-lines-");
  const origin = join(root, "origin.git");
  const dir = join(root, "clone");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  await git(root, ["clone", "--quiet", origin, dir]);
  await git(dir, ["config", "user.name", "Crewmate"]);
  await git(dir, ["config", "user.email", "crew@localhost"]);
  const commit: Commit = async (name, on, merging) => {
    await git(dir, ["checkout", "--quiet", "--detach", on]);
    if (merging) await git(dir, ["merge", "--quiet", "--no-ff", "--no-commit", merging]);
    writeFileSync(join(dir, `${name}.csv`), `${name},total\n`.repeat(LINES[name]));
    await git(dir, ["add", "--all"]);
    await git(dir, ["commit", "--quiet", "-m", `feat(${name}): add its totals`]);
    return git(dir, ["rev-parse", "HEAD"]);
  };
  writeFileSync(join(dir, "README.md"), "# totals\n");
  await git(dir, ["add", "--all"]);
  await git(dir, ["commit", "--quiet", "-m", "chore: start the project"]);
  const old = await git(dir, ["rev-parse", "HEAD"]);
  const now = await commit("main", old);
  const history = await make(commit, { old, now });
  await git(dir, ["push", "--quiet", "origin", `${now}:refs/heads/main`]);
  await git(dir, ["push", "--quiet", "origin", `${history.head}:refs/heads/inf/own`]);
  await git(dir, ["fetch", "--quiet", "origin"]);
  return { origin, dir, history };
}

/** The change's record in a project of its own, with the two versions under it in these states. */
function recorded(
  db: AppDatabase,
  tasks: TaskService,
  dir: string,
  history: History,
  states: { first: State; second: State },
): TaskRecord {
  const repoId = `${states.first}, ${states.second}`;
  const elsewhere = `beside ${repoId}`;
  const other = "0".repeat(40);
  const addProject = (id: string) =>
    seedProject(db, {
      id,
      name: id,
      path: join(dir, id),
      origin: `https://github.com/acme/${encodeURIComponent(id)}.git`,
      delivery: "queue-pr",
    });
  addProject(repoId);
  addProject(elsewhere);
  const own: string[] = [];
  let builtOn: { task: string; branch: string; head: string } | undefined;
  for (const part of ["first", "second"] as const) {
    const state = states[part];
    const version = history[part];
    const id = `${part} of ${repoId}`;
    const project = state === "approved in another project" ? elsewhere : repoId;
    seedTask(tasks, {
      id,
      title: `Add the ${part} totals`,
      status: "idle",
      repoId: project,
      branch: `inf/${part}`,
      worktreeDir: join(dir, id),
    });
    const kept: Record<State, MergeAuthorization | undefined> = {
      "approved at this version": mergeApproval(project, [version]),
      "approved earlier and repaired to this version": mergeApproval(project, [other, version]),
      "approved behind the task's approval of another pull request": {
        ...mergeApproval(project, [other]),
        queued: [mergeApproval(project, [version])],
      },
      "approved and merged": mergeApproval(project, [version], "consumed"),
      "not approved, named by the change's record as where it started": mergeApproval(
        project,
        [version],
        "revoked",
      ),
      "pushed without an approval": undefined,
      "approval withdrawn": mergeApproval(project, [version], "revoked"),
      "approval ended by other work": mergeApproval(project, [version], "invalidated"),
      "approval replaced by a newer card": mergeApproval(project, [version], "superseded"),
      "approved as an earlier version of the change itself": undefined,
      "approved in another project": mergeApproval(project, [version]),
    };
    const mergeAuthorization = kept[state];
    seedDelivery(tasks, id, {
      mode: "queue-pr",
      headSha: version,
      ...(mergeAuthorization ? { mergeAuthorization } : {}),
    });
    if (state === "approved and merged")
      tasks.close(id, { status: "done", reason: "merged", actor: "host" });
    if (state === "not approved, named by the change's record as where it started")
      builtOn = { task: id, branch: `inf/${part}`, head: version };
    if (state === "approved as an earlier version of the change itself") own.push(version);
  }
  const id = `the change of ${repoId}`;
  seedTask(tasks, {
    id,
    title: "Add its own totals",
    status: "idle",
    repoId,
    repoDir: dir,
    branch: "inf/own",
    worktreeDir: join(dir, id),
  });
  if (builtOn) tasks.placement.setBuiltOn(id, builtOn);
  // Its own versions are recorded one after the other, as each push records its head.
  for (const [index, version] of own.entries())
    seedDelivery(tasks, id, {
      mode: "queue-pr",
      headSha: version,
      mergeAuthorization: mergeApproval(repoId, own.slice(0, index + 1) as [string, ...string[]]),
    });
  seedDelivery(tasks, id, { mode: "queue-pr", headSha: history.head });
  return tasks.get(id) as TaskRecord;
}

/** Asks git once per distinct question: the answers depend on nothing else here. */
function once<A extends unknown[], R>(ask: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const answers = new Map<string, Promise<R>>();
  return (...args) => {
    const question = JSON.stringify(args);
    const answer = answers.get(question) ?? ask(...args);
    answers.set(question, answer);
    return answer;
  };
}

describe("a change's own lines, over every pair of states of the versions under it", () => {
  it.each(Object.entries(HISTORIES))("%s", async (_name, { make, ...expected }) => {
    const { origin, dir, history } = await project(make);
    const real = new WorkspaceService(appPathsFor(scratchDir("infinitary-own-lines-home-")));
    const workspace = {
      commitsUnder: once(real.commitsUnder.bind(real)),
      changeLines: once(real.changeLines.bind(real)),
    };
    const copies = new WorkingCopies(scratchDir("infinitary-own-lines-computer-"), { pool: false });
    const copy = await copies.prepare("t-own", { origin });
    // A computer's copy starts with the default branch alone; the change is made there.
    await git(copy.dir, ["fetch", "--quiet", "origin", "inf/own"]);
    const readThere = once(
      (head?: string, builtOn?: string, batches?: readonly string[], from?: readonly string[]) =>
        copies.revision(
          "t-own",
          head,
          builtOn,
          batches,
          undefined,
          undefined,
          undefined,
          undefined,
          from,
        ),
    );
    const machines = {
      revision: (
        _machine: string,
        _task: string,
        head?: string,
        builtOn?: string,
        batches?: readonly string[],
        _fresh?: boolean,
        _since?: string,
        from?: readonly string[],
      ) => readThere(head, builtOn, batches, from),
    };
    const db = freshDatabase();
    const tasks = new TaskService({ db, strict: true });
    const wrong: string[] = [];
    let cases = 0;
    for (const first of EVERY_STATE)
      for (const second of EVERY_STATE) {
        // A record names one version it started on.
        if (
          first === second &&
          first === "not approved, named by the change's record as where it started"
        )
          continue;
        cases += 1;
        const record = recorded(db, tasks, dir, history, { first, second });
        const lines = STATES[first]
          ? STATES[second]
            ? expected.both
            : [expected.first]
          : [STATES[second] ? expected.second : expected.neither];
        const read = { head: history.head, batchBases: history.batches };
        const here = await ownChangeLines({ tasks, workspace }, record, read);
        const reading = await machines.revision(
          "computer",
          record.id,
          history.head,
          tasks.graph.startedOn(record)?.head,
          history.batches,
        );
        const there = await ownChangeLines({ tasks, workspace, machines }, record, {
          ...read,
          there: { machine: "computer", reading },
        });
        for (const [where, count] of [
          ["here", here],
          ["there", there],
        ] as const)
          if (!count || !lines.includes(count.added) || count.deleted !== 0)
            wrong.push(
              `first ${first}; second ${second}: ${count?.added} lines ${where}, not ${lines.join(" or ")}`,
            );
        if (here?.base !== there?.base)
          wrong.push(`first ${first}; second ${second}: the two computers count from two versions`);
      }
    expect(cases).toBe(120);
    expect(wrong).toEqual([]);
  });
});
