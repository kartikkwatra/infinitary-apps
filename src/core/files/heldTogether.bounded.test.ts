import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  LEFT,
  type Left,
  sidesOf,
  stepsRead,
  writeSteps,
} from "../../../tests/helpers/leftDatabases";
import { trip } from "../../../tests/helpers/recordTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { bringTaskFolders } from "../homeMove/handOverCopies";
import { HandOverJournal, undoHandOver } from "../homeMove/handOverJournal";
import { APP_GIT_IDENTITY, git } from "../workspace/git";
import { packWork, unpackWork } from "../workspace/workMove";

/**
 * Outside issue #2400: a computer's work handed to the first mate, and a task
 * that moved to another computer and back, put a newer database over an older
 * one and left the older one's log beside it, so the newest rows were lost.
 *
 * Bounded check of the rule: once a newer copy of a task's folder is in
 * place, each database in it reads as it did where it came from, whatever
 * either side's program left beside it, and what a hand-over set aside reads
 * as it did before. Every pair of a program closed, stopped with its log and
 * stopped inside a change runs through both real paths, with real databases.
 */

// Integration budget (docs/test-cohorts.md): real git packs and unpacks each trip.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const OLDER = "33 rows to step 33, 0 half made, check ok";
const NEWER = "111 rows to step 111, 0 half made, check ok";
const PAIRS = LEFT.flatMap((older) => LEFT.map((newer): [Left, Left] => [older, newer]));

/** The service's folder of a task, the first mate's older one, and the hand-over of one to the other. */
function handOver(root = scratchDir("infinitary-held-together-")) {
  const work = join(root, "work", "tasks", "t1");
  const home = join(root, "home", "crewmates", "t1");
  const aside = join(root, "aside", "crewmates", "t1");
  const journal = new HandOverJournal([], () => {}, join(root, "made-since"));
  return {
    root,
    evidence: {
      work: join(work, "evidence"),
      home: join(home, "evidence"),
      aside: join(aside, "evidence"),
    },
    run: () => bringTaskFolders(work, home, aside, journal),
    undo: () => undoHandOver(journal.steps, join(root, "made-since"), () => {}),
  };
}

const BRANCH = "inf/count-steps";

/** A started task here and its working copy on another computer, with the move that carries it either way. */
async function tripOutAndBack() {
  const root = scratchDir("infinitary-held-together-");
  const project = join(root, "project");
  await git(root, ["init", "--quiet", "--initial-branch", BRANCH, project]);
  writeFileSync(join(project, "steps.ts"), "export const steps = 111;\n");
  await git(project, ["add", "."]);
  await git(project, [...APP_GIT_IDENTITY, "commit", "--quiet", "-m", "feat: count steps"]);
  const side = async (name: string) => {
    const cwd = join(root, name, "work");
    await git(root, ["clone", "--quiet", project, cwd]);
    return { cwd, evidence: join(root, name, "evidence") };
  };
  const [here, there] = [await side("here"), await side("there")];
  const move = async (from: typeof here, to: typeof here) => {
    const pack = join(root, "move.pack");
    const packed = await packWork(from.cwd, BRANCH, { evidence: from.evidence }, pack);
    await unpackWork(to.cwd, pack, { evidence: to.evidence }, packed.pack);
  };
  return { root, here, there, out: () => move(here, there), back: () => move(there, here) };
}

describe("a database in a task's folder keeps its newest rows", () => {
  it.each(PAIRS)(
    "handed to the first mate, whose own was left with %s and the service's with %s",
    async (older, newer) => {
      const { root, evidence, run } = handOver();
      writeSteps(join(evidence.home, "notes.db"), 1, 33, older);
      cpSync(evidence.home, evidence.work, { recursive: true });
      writeSteps(join(evidence.work, "notes.db"), 34, 111, newer);

      await run();

      expect(stepsRead(join(evidence.home, "notes.db"), root)).toBe(NEWER);
      expect(stepsRead(join(evidence.aside, "notes.db"), root)).toBe(OLDER);
    },
  );

  it.each(PAIRS)("moved out left with %s, and back left with %s", async (older, newer) => {
    const { root, here, there, out, back } = await tripOutAndBack();
    writeSteps(join(here.evidence, "notes.db"), 1, 33, older);

    await out();
    expect(stepsRead(join(there.evidence, "notes.db"), root)).toBe(OLDER);
    writeSteps(join(there.evidence, "notes.db"), 34, 111, newer);
    await back();

    expect(stepsRead(join(here.evidence, "notes.db"), root)).toBe(NEWER);
  });

  it("comes back whole when the move names one its project ignores", async () => {
    const { root, here, there } = await tripOutAndBack();
    for (const { cwd } of [here, there])
      writeFileSync(join(cwd, ".git", "info", "exclude"), "notes.db*\n");
    writeSteps(join(here.cwd, "notes.db"), 1, 33, "its log");
    writeSteps(join(there.cwd, "notes.db"), 1, 111, "closed");
    const pack = join(root, "move.pack");
    await packWork(there.cwd, BRANCH, {}, pack, ["notes.db"]);

    await unpackWork(here.cwd, pack, {});

    expect(stepsRead(join(here.cwd, "notes.db"), root)).toBe(NEWER);
  });

  // A lost answer has the same move unpacked a second time (`unpackWork`).
  it("keeps its own log when the move is unpacked twice", async () => {
    const { root, here, there } = await tripOutAndBack();
    for (const { cwd } of [here, there])
      writeFileSync(join(cwd, ".git", "info", "exclude"), "notes.db\n");
    writeSteps(join(there.cwd, "notes.db"), 1, 111, "its log");
    const pack = join(root, "move.pack");
    await packWork(there.cwd, BRANCH, {}, pack, ["notes.db"]);
    await unpackWork(here.cwd, pack, {});

    await unpackWork(here.cwd, pack, {});

    expect(stepsRead(join(here.cwd, "notes.db"), root)).toBe(NEWER);
  });
});

// The log is the tracked database's own: only the two together hold the newest rows.
it("brings a kept log along with the database its project tracks", async () => {
  const { root, here, there } = await tripOutAndBack();
  writeSteps(join(there.cwd, "notes.db"), 1, 111, "its log");
  writeFileSync(join(there.cwd, ".gitignore"), "*.db-wal\n*.db-shm\n");
  await git(there.cwd, ["add", "."]);
  await git(there.cwd, [...APP_GIT_IDENTITY, "commit", "--quiet", "-m", "feat: keep notes"]);
  await git(here.cwd, ["pull", "--quiet", there.cwd, BRANCH]);
  const pack = join(root, "move.pack");
  await packWork(there.cwd, BRANCH, {}, pack, ["notes.db-wal"]);

  await unpackWork(here.cwd, pack, {});

  expect(stepsRead(join(here.cwd, "notes.db"), root)).toBe(NEWER);
});

describe("a log whose own database was removed", () => {
  it("stays out of the first mate's older database, in the service's folder", async () => {
    const { root, evidence, run } = handOver();
    writeSteps(join(evidence.home, "notes.db"), 1, 33, "closed");
    cpSync(evidence.home, evidence.work, { recursive: true });
    writeSteps(join(evidence.work, "notes.db"), 34, 111, "its log");
    rmSync(join(evidence.work, "notes.db"));

    await run();

    expect(stepsRead(join(evidence.home, "notes.db"), root)).toBe(OLDER);
    expect(existsSync(join(evidence.work, "notes.db-wal"))).toBe(true);
  });

  it("stays out of the older database a task comes back to", async () => {
    const { root, here, there, out, back } = await tripOutAndBack();
    writeSteps(join(here.evidence, "notes.db"), 1, 33, "closed");
    await out();
    writeSteps(join(there.evidence, "notes.db"), 34, 111, "its log");
    rmSync(join(there.evidence, "notes.db"));

    await back();

    expect(stepsRead(join(here.evidence, "notes.db"), root)).toBe(OLDER);
  });
});

it("takes the hand-over back with each database's own log beside it", async () => {
  const { root, evidence, run, undo } = handOver();
  writeSteps(join(evidence.home, "notes.db"), 1, 33, "its log");
  cpSync(evidence.home, evidence.work, { recursive: true });
  writeSteps(join(evidence.work, "notes.db"), 34, 111, "its log");
  await run();

  expect(undo()).toEqual([]);

  expect(stepsRead(join(evidence.home, "notes.db"), root)).toBe(OLDER);
  expect(sidesOf(join(evidence.home, "notes.db"))).toEqual(["", "-wal", "-shm"]);
  expect(stepsRead(join(evidence.work, "notes.db"), root)).toBe(NEWER);
});

// Nothing is deleted that a person could still need: `trip-journal` is their words, not SQLite's undo journal.
it("keeps a file of the person's own that only ends as an undo journal does", async () => {
  const { here, there, out, back } = await tripOutAndBack();
  mkdirSync(here.evidence, { recursive: true });
  writeFileSync(join(here.evidence, "trip"), "Lisbon\n");
  await out();
  writeFileSync(join(there.evidence, "trip"), "Lisbon, then Porto\n");
  writeFileSync(join(here.evidence, "trip-journal"), "Day one: rain.\n");

  await back();

  expect(readFileSync(join(here.evidence, "trip"), "utf8")).toBe("Lisbon, then Porto\n");
  expect(readFileSync(join(here.evidence, "trip-journal"), "utf8")).toBe("Day one: rain.\n");
});

/** Adds a commit to `main` of the git folder at `dir`, bare or not, and answers its id. */
async function commit(dir: string, message: string): Promise<string> {
  const parent = await git(dir, ["rev-parse", "--verify", "--quiet", "main"]).catch(() => "");
  const tree = await git(dir, ["write-tree"]);
  const id = await git(dir, [
    ...APP_GIT_IDENTITY,
    "commit-tree",
    tree,
    ...(parent ? ["-p", parent] : []),
    "-m",
    message,
  ]);
  await git(dir, ["update-ref", "refs/heads/main", id]);
  return id;
}

const historyOf = (dir: string) => git(dir, ["log", "--format=%s", "main"]);

/** A crewmate's own small repository: its git folder inside its files, or bare. */
const REPOSITORIES = [
  { kind: "with its files", name: "site", init: [] },
  { kind: "bare", name: "site.git", init: ["--bare"] },
];

describe("a git repository in a task's folder crosses whole", () => {
  it.each(REPOSITORIES)(
    "handed to the first mate, a repository $kind points at its newest commit",
    async ({ name, init }) => {
      const { evidence, run } = handOver();
      const home = join(evidence.home, name);
      const work = join(evidence.work, name);
      mkdirSync(evidence.home, { recursive: true });
      await git(evidence.home, ["init", "--quiet", "--initial-branch=main", ...init, home]);
      await commit(home, "older work");
      cpSync(evidence.home, evidence.work, { recursive: true });
      await commit(work, "newer work");
      await git(work, ["pack-refs", "--all"]);

      await run();

      expect(await historyOf(home)).toBe("newer work\nolder work");
      expect(await historyOf(join(evidence.aside, name))).toBe("older work");
    },
  );

  it.each(REPOSITORIES)(
    "moved out and back, a repository $kind points at its newest commit",
    async ({ name, init }) => {
      const { here, there, out, back } = await tripOutAndBack();
      const [home, away] = [join(here.evidence, name), join(there.evidence, name)];
      mkdirSync(here.evidence, { recursive: true });
      await git(here.evidence, ["init", "--quiet", "--initial-branch=main", ...init, home]);
      await commit(home, "older work");
      // Packed branches leave `refs` with no file in it, which a list of files does not name.
      await git(home, ["pack-refs", "--all"]);

      await out();
      expect(await historyOf(away)).toBe("older work");
      await commit(away, "newer work");
      await git(away, ["pack-refs", "--all"]);
      const onlyHere = await commit(home, "made here meanwhile");
      await back();

      expect(await historyOf(home)).toBe("newer work\nolder work");
      expect(await git(home, ["log", "-1", "--format=%s", onlyHere])).toBe("made here meanwhile");
    },
  );

  it("moved as a folder its project ignores, a bare repository points at its newest commit", async () => {
    const { root, here, there } = await tripOutAndBack();
    for (const { cwd } of [here, there]) {
      writeFileSync(join(cwd, ".git", "info", "exclude"), "site.git/\n");
      await git(cwd, ["init", "--quiet", "--initial-branch=main", "--bare", "site.git"]);
    }
    await commit(join(here.cwd, "site.git"), "older work");
    await commit(join(there.cwd, "site.git"), "newer work");
    await git(join(there.cwd, "site.git"), ["pack-refs", "--all"]);
    const pack = join(root, "move.pack");
    await packWork(there.cwd, BRANCH, {}, pack, ["site.git"]);

    await unpackWork(here.cwd, pack, {});

    expect(await historyOf(join(here.cwd, "site.git"))).toBe("newer work");
  });

  it("moved among the edits its project does not ignore, a bare repository opens", async () => {
    const { root, here, there } = await tripOutAndBack();
    const away = join(there.cwd, "site.git");
    await git(there.cwd, ["init", "--quiet", "--initial-branch=main", "--bare", away]);
    await commit(away, "newer work");
    await git(away, ["pack-refs", "--all"]);
    const pack = join(root, "move.pack");
    await packWork(there.cwd, BRANCH, {}, pack);

    await unpackWork(here.cwd, pack, {});

    expect(await historyOf(join(here.cwd, "site.git"))).toBe("newer work");
  });

  it.each(REPOSITORIES)(
    "brought home with a conversation's history, a repository $kind points at its newest commit",
    async ({ name, init }) => {
      const { sessions, recordDir, copy } = trip(scratchDir("infinitary-held-together-"));
      const [home, away] = [join(recordDir, name), join(sessions, name)];
      mkdirSync(recordDir, { recursive: true });
      await git(recordDir, ["init", "--quiet", "--initial-branch=main", ...init, home]);
      await commit(home, "older work");
      cpSync(home, away, { recursive: true });
      await commit(away, "newer work");
      await git(away, ["pack-refs", "--all"]);

      await copy.copyAgain();

      expect(await historyOf(home)).toBe("newer work\nolder work");
    },
  );
});
