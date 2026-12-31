import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mounts, nothingMounted } from "../../../tests/helpers/mounts";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FolderHoldsMount } from "../folderMounts";
import { PlacedTasks } from "../helper/placedTasks";
import { WorkingCopies } from "../helper/workingCopies";
import {
  PurgedFolderHolds,
  removeLeftPurgedFolders,
  removePurgedFolders,
} from "../orchestrator/purgedFolders";
import { appPathsFor } from "../paths";
import { removeUnlocking, renameUnlocking } from "../removePastRefusals";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { deleteTree } from "../workspace/deleteTree";
import { git } from "../workspace/git";
import { WorkspaceService } from "../workspace/workspaceService";
import { ClosedTaskFiles } from "./closedTaskFiles";
import { REST_MS, RestingTaskFiles } from "./restingTaskFiles";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";
import { provisionTaskTemp, removeOwnedTempFolder } from "./taskTemp";

// Integration budget (docs/test-cohorts.md): real git, one repository and four
// closes for each way that works on a working copy.
vi.setConfig({ testTimeout: 15_000 });

// The test setup loads some of these modules before the mocks below.
vi.hoisted(() => vi.resetModules());
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("../platform", async (load) =>
  (await import("../../../tests/helpers/mounts")).platformWithMounts(load),
);
vi.mock("../plainFs", async (load) =>
  (await import("../../../tests/helpers/mounts")).plainFsWithMounts(load),
);

/**
 * Formal verification (bounded check), from INF-21923's goal: every delete
 * of a task's folders leaves a folder that holds a mounted disk or folder in
 * place, with everything mounted there, and says why; once nothing is
 * mounted there, the same delete takes it.
 *
 * It runs every way the app deletes a task's folder, through the real
 * passes, git and `rm`, against every place in `HELD`, on Linux, where a
 * folder mounted from the same disk looks like any other but for the
 * system's own list. `folderMounts.bounded.test.ts` holds how each system is
 * read.
 */

const TASK = "a1b2c3d4";
const DAY = 24 * 60 * 60 * 1000;
const KEPT_WORDS = "someone else's files";

/** A folder the app is about to delete; `run` tries it and answers the mounts it named, if any. */
type Laid = { folder: string; trash: string; run: () => Promise<unknown> };

function appHere() {
  const paths = appPathsFor(realpathSync(scratchDir("infinitary-mounted-")));
  mkdirSync(paths.worktreeTrashDir, { recursive: true });
  return { paths, trash: paths.worktreeTrashDir };
}

function made(folder: string): string {
  mkdirSync(join(folder, "built"), { recursive: true });
  writeFileSync(join(folder, "built", "app.o"), "x");
  return folder;
}

async function projectHere(at: string): Promise<string> {
  const repo = join(at, "project");
  mkdirSync(repo, { recursive: true });
  await git(repo, ["init", "--quiet", "--initial-branch", "main"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "maintenance.auto", "false"]);
  writeFileSync(join(repo, ".gitignore"), "/out/\n/target/\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "--quiet", "-m", "first"]);
  return repo;
}

const mountsOf = (refusal: unknown) =>
  refusal instanceof FolderHoldsMount ? refusal.mounts : refusal;

/** The working copy of a closed task, and the close that takes it. */
async function closedCopy(options: { pool: false } | undefined): Promise<Laid> {
  const { paths, trash } = appHere();
  const workspace = new WorkspaceService(paths, options);
  const task = await workspace.createTaskWorktree(TASK, await projectHere(paths.userData));
  return {
    folder: made(realpathSync(task.cwd)),
    trash,
    run: async () => {
      const retired = await workspace.retireTaskWorktree(task);
      await workspace.poolSettled();
      await workspace.deletionsSettled();
      return retired.outcome === "kept" ? retired.mounts : undefined;
    },
  };
}

/** The working copy another computer made for a task, and the save and removal its home asks for at the close. */
async function closedCopyThere(): Promise<Laid> {
  const dataDir = realpathSync(scratchDir("infinitary-mounted-there-"));
  const copies = new WorkingCopies(dataDir, { pool: false });
  const project = await projectHere(dataDir);
  await git(project, ["config", "receive.denyCurrentBranch", "ignore"]);
  const { dir } = await copies.prepare(TASK, { origin: project });
  return {
    folder: made(dir),
    trash: join(dataDir, "worktree-trash"),
    run: () =>
      copies
        .keep(TASK)
        .then(({ kept }) => copies.retire(TASK, kept?.sha ?? null))
        .then(() => undefined, mountsOf),
  };
}

/** What another computer keeps of a closed task a week later. */
function leftoversThere(keep?: Parameters<PlacedTasks["removeLeftovers"]>[1]) {
  return async (): Promise<Laid> => {
    const dataDir = realpathSync(scratchDir("infinitary-mounted-there-"));
    const tasks = new PlacedTasks(dataDir);
    const { root } = tasks.ensure(TASK);
    tasks.writeState(TASK, { turn: 1, seq: 1, kept: 1, closed: true });
    return {
      folder: made(join(root, "lab")),
      trash: join(dataDir, "worktree-trash"),
      run: async () => (await tasks.removeLeftovers(TASK, keep)).mounts,
    };
  };
}

const WAYS: Record<string, () => Promise<Laid>> = {
  "a delete in place": async () => {
    const { paths, trash } = appHere();
    const folder = made(join(paths.worktreesDir, TASK));
    return { folder, trash, run: async () => mountsOf((await removeUnlocking(folder))[0]) };
  },
  "a move to the trash": async () => {
    const { paths, trash } = appHere();
    const folder = made(join(paths.worktreesDir, TASK));
    return {
      folder,
      trash,
      run: () => renameUnlocking(folder, join(trash, "aside")).then(() => undefined, mountsOf),
    };
  },
  "a delete below the window": async () => {
    const { paths, trash } = appHere();
    const folder = made(join(paths.worktreesDir, TASK));
    return { folder, trash, run: async () => mountsOf((await deleteTree(folder))[0]) };
  },
  "a working copy at the close": () => closedCopy({ pool: false }),
  "a working copy going back to the warm pool": () => closedCopy(undefined),
  "a closed task's working copy on another computer": closedCopyThere,
  "a return to the pool a quit cut short": async () => {
    const { paths, trash } = appHere();
    const repo = await projectHere(paths.userData);
    const first = new WorkspaceService(paths);
    await first.retireTaskWorktree(await first.createTaskWorktree(TASK, repo));
    await first.poolSettled();
    const [slot] = first.pooledTrees() as [string];
    const staging = join(realpathSync(dirname(slot)), "returning-0badc0de");
    await git(repo, ["worktree", "move", slot, staging]);
    return {
      folder: made(staging),
      trash,
      run: async () => {
        const said = vi.spyOn(console, "warn").mockImplementation(() => {});
        const started = new WorkspaceService(paths);
        started.sweepPool();
        await started.poolSettled();
        await started.deletionsSettled();
        // No task's record names a tree in the pool, so its reason is in the log.
        const reasons = said.mock.calls.flat().map(mountsOf);
        said.mockRestore();
        return reasons.find((reason) => reason === "mounted" || reason === "unknown");
      },
    };
  },
  "the temporary folder at the close": async () => {
    const { paths, trash } = appHere();
    const folder = join(paths.crewmatesDir, TASK);
    provisionTaskTemp(folder);
    return {
      folder: made(join(folder, "temp")),
      trash,
      run: async () => {
        const went = await removeOwnedTempFolder(folder, trash, TASK, (dir) => {
          void removeUnlocking(dir);
        });
        if (went.status !== "pending") return undefined;
        return went.reason === "a volume is still mounted"
          ? "mounted"
          : went.reason === "the temporary folder could not be verified"
            ? "unknown"
            : went.reason;
      },
    };
  },
  "leftovers a week later": async () => {
    const { paths, trash } = appHere();
    let now = 100 * DAY;
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => now, strict: true });
    const workspace = new WorkspaceService(paths, { pool: false });
    seedTask(tasks, { id: TASK, title: "Footer", status: "cancelled" });
    const files = new ClosedTaskFiles({
      paths,
      tasks,
      deleteInBackground: (dir) => workspace.deleteInBackground(dir),
      now: () => now,
    });
    now += 8 * DAY;
    return {
      folder: made(join(paths.crewmatesDir, TASK, "lab")),
      trash,
      run: async () => {
        await files.sweep();
        await workspace.deletionsSettled();
        return tasks.timeline(TASK).find((event) => event.data?.leftoverMounts)?.data
          ?.leftoverMounts;
      },
    };
  },
  "leftovers on another computer": leftoversThere(),
  "leftovers another computer keeps longer": leftoversThere({
    key: "INF-1",
    title: "Footer",
    closedAt: 1,
    until: null,
    at: 1,
  }),
  "a resting task's marked cache": async () => {
    const { paths, trash } = appHere();
    const work = await projectHere(paths.userData);
    const folder = made(join(work, "target"));
    writeFileSync(
      join(folder, "CACHEDIR.TAG"),
      "Signature: 8a477f597d28d172789f06886806bc55\n# made by a build tool\n",
    );
    return {
      folder,
      trash,
      run: async () => {
        let said: unknown;
        const deletes: Promise<unknown>[] = [];
        await new RestingTaskFiles({
          tasks: () => [{ id: TASK, work, temp: join(paths.crewmatesDir, TASK, "temp") }],
          lastWorked: () => 0,
          working: () => false,
          cleanCheckout: async () => null,
          trashDir: trash,
          deleteInBackground: (dir) => deletes.push(removeUnlocking(dir)),
          now: () => REST_MS,
          holders: async () => ({ status: "checked", holders: [] }),
          staysMounted: (_task, reason) => {
            said = reason;
          },
        }).sweep();
        await Promise.all(deletes);
        return said;
      },
    };
  },
  "the purge of a task's data": async () => {
    const { paths, trash } = appHere();
    const folder = made(join(paths.crewmatesDir, TASK));
    return {
      folder,
      trash,
      run: async () =>
        mountsOf((await removePurgedFolders([{ taskId: TASK, dir: folder }], [], 0))[0]),
    };
  },
};

/** Where in the folder something is mounted, and what a delete must say of it. */
const HELD = [
  { place: "", file: "precious.txt", says: "mounted" },
  { place: "out/my volume", file: "out/my volume/precious.txt", says: "mounted" },
  { place: "out/one.txt", file: "out/one.txt", says: "mounted" },
  { place: "out", file: "out/precious.txt", says: "unknown" },
] as const;

beforeEach(() => nothingMounted());

describe("a task's folder something is mounted in", () => {
  it.each(Object.keys(WAYS))("stays through %s, and goes once nothing is mounted", async (way) => {
    let cases = 0;
    for (const { place, file, says } of HELD) {
      nothingMounted();
      const { folder, trash, run } = await (WAYS[way] as () => Promise<Laid>)();
      const precious = join(folder, file);
      mkdirSync(dirname(precious), { recursive: true });
      writeFileSync(precious, KEPT_WORDS);
      if (says === "mounted") mounts.at = [join(folder, place)];
      else mounts.answer = Object.assign(new Error("permission denied"), { code: "EACCES" });

      expect({ place, says: await run() }).toEqual({ place, says });
      expect(readFileSync(precious, "utf8")).toBe(KEPT_WORDS);
      expect(existsSync(join(folder, "built", "app.o"))).toBe(true);
      expect(existsSync(trash) ? readdirSync(trash) : []).toEqual([]);

      nothingMounted();
      await run();
      expect(existsSync(folder)).toBe(false);
      cases++;
    }
    expect(cases).toBe(4);
  });

  // Each was seen with a real disk on a hosted computer: one mounted on a
  // working copy hides its checkout, and a Mac or Windows volume has a folder
  // of its own that no one may read.
  const COPIES: [string, () => Promise<Laid>][] = [
    ["at home", () => closedCopy({ pool: false })],
    ["on another computer", closedCopyThere],
  ];

  it.each(COPIES)(
    "is named as why a working copy %s stays when its own checkout is out of sight",
    async (_, lay) => {
      const { folder, run } = await lay();
      rmSync(join(folder, ".git"));
      mounts.at = [folder];
      expect(await run()).toBe("mounted");
      expect(existsSync(join(folder, "built", "app.o"))).toBe(true);
    },
  );

  it.each(COPIES)(
    "is named as why a working copy %s stays when its work holds a file nobody may read",
    async (_, lay) => {
      const { folder, run } = await lay();
      const closed = join(folder, "disk", "closed.txt");
      mkdirSync(dirname(closed));
      writeFileSync(closed, "photographs\n");
      chmodSync(closed, 0o000);
      mounts.at = [dirname(closed)];
      expect(await run()).toBe("mounted");
      expect(existsSync(closed)).toBe(true);
    },
  );

  it("keeps an empty folder with no task too, which a disk mounted on a working copy can look like", async () => {
    const { paths } = appHere();
    const workspace = new WorkspaceService(paths);
    const folder = join(paths.worktreesDir, TASK);
    mkdirSync(folder, { recursive: true });
    mounts.at = [folder];
    expect(await workspace.removeEmptyWorktreeDir(TASK).catch(mountsOf)).toBe("mounted");
    expect(existsSync(folder)).toBe(true);

    nothingMounted();
    expect(await workspace.removeEmptyWorktreeDir(TASK)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it("is named as why a marked cache stays when a folder in it cannot be read", async () => {
    const { folder, run } = await (WAYS["a resting task's marked cache"] as () => Promise<Laid>)();
    const closed = join(folder, ".Trashes");
    mkdirSync(closed);
    chmodSync(closed, 0o000);
    onTestFinished(() => chmodSync(closed, 0o755));
    mounts.at = [folder];
    expect(await run()).toBe("mounted");
    expect(existsSync(join(folder, "built", "app.o"))).toBe(true);
  });

  // No record names a purged task's folder any more, so only a start can take it.
  it("goes at the first start that finds nothing mounted in a purged task's folder", async () => {
    const { paths } = appHere();
    const folder = made(join(paths.crewmatesDir, TASK));
    const holds = new PurgedFolderHolds(new SettingsStore(openInMemoryDatabase()));
    const start = () => removeLeftPurgedFolders(paths.crewmatesDir, holds, () => false);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mounts.at = [join(folder, "built")];
    await removePurgedFolders([{ taskId: TASK, dir: folder }], [], 0, holds);
    await start();
    expect(existsSync(join(folder, "built", "app.o"))).toBe(true);

    nothingMounted();
    await start();
    expect(existsSync(folder)).toBe(false);
    expect(holds.held()).toEqual([]);
    vi.restoreAllMocks();
  });

  it("takes the rest of a closed task's leftovers, and says once why one stays", async () => {
    const { paths } = appHere();
    let now = 100 * DAY;
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => now, strict: true });
    const workspace = new WorkspaceService(paths, { pool: false });
    seedTask(tasks, { id: TASK, title: "Footer", status: "cancelled" });
    const folder = join(paths.crewmatesDir, TASK);
    for (const part of ["evidence", "lab"]) made(join(folder, part));
    const files = new ClosedTaskFiles({
      paths,
      tasks,
      deleteInBackground: (dir) => workspace.deleteInBackground(dir),
      now: () => now,
    });
    const lines = () =>
      tasks
        .timeline(TASK)
        .filter((event) => event.data?.leftoverMounts || event.data?.removedFiles)
        .map((event) => event.text);
    mounts.at = [join(folder, "lab", "volume")];
    for (let pass = 0; pass < 3; pass++) {
      now += 8 * DAY;
      await files.sweep();
    }
    expect(readdirSync(folder)).toEqual(["lab"]);
    expect(lines()).toEqual([
      "leftover files removed: the evidence folder, 1 B",
      "leftover files kept: a disk or folder is still mounted there",
    ]);

    nothingMounted();
    await files.sweep();
    expect(readdirSync(folder)).toEqual([]);
    expect(lines()).toHaveLength(3);
    await workspace.deletionsSettled();
  });
});
