import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type * as Git from "./git";
import { git } from "./git";
import { cleanUp } from "./gitCleanup";
import { makeMissingRefs, nameSavedWorkAgain } from "./savedWorkRefs";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** What another program does to a folder between the repair's read of its refs and its write. */
const meanwhile = vi.hoisted(() => new Map<string, () => void>());
/** What another program does to a folder while the repair checks that its saves are whole. */
const whileChecked = vi.hoisted(() => new Map<string, () => void>());
vi.mock("./git", async (importOriginal) => {
  const real = await importOriginal<typeof Git>();
  return {
    ...real,
    git: (repoDir: string, args: string[], options?: object) => {
      if (args[0] === "update-ref") {
        meanwhile.get(repoDir)?.();
        meanwhile.delete(repoDir);
      }
      if (args.includes("--objects")) whileChecked.get(repoDir)?.();
      return real.git(repoDir, args, options);
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

// INF-13489, for INF-13480's finding: a move of the first mate carried saved
// work's commits into each project and left the refs naming them behind, so no
// task could start from that work. The rule: after a launch, a ref the record
// names is at its recorded commit if it was missing and git holds that commit
// whole, and every other ref, the checkout and the index are as they were.

/** What git holds of the commit the record names. */
const COMMITS = [
  "whole",
  "gone",
  "without a file",
  "without a folder",
  "without its parent",
  "a file's id",
  "a tag's id",
] as const;
type Commit = (typeof COMMITS)[number];

/** What stands at the ref's name when the launch comes. */
const REFS = [
  "missing",
  "missing, with an empty folder in its place",
  "at the recorded commit",
  "at the recorded commit, packed",
  "at another commit",
  "at another commit, packed",
  "made meanwhile at another commit",
  "a link to a missing branch",
  "unreadable",
] as const;
type Ref = (typeof REFS)[number];
type Save = { commit: Commit; ref: Ref };

const SIDES = ["a", "b"] as const;
const refOf = (side: string) => `refs/infinitary/kept/${side}`;

let template: string;
let other: string;
const shas = new Map<string, string>();

beforeAll(async () => {
  template = scratchDir("infinitary-saved-refs-");
  const run = (...args: string[]) => git(template, args);
  await run("init", "--quiet", "--initial-branch=main");
  await run("config", "user.name", "Test");
  await run("config", "user.email", "test@localhost");
  writeFileSync(join(template, "readme"), "first\n");
  await run("add", "readme");
  await run("commit", "--quiet", "-m", "first");
  const base = await run("rev-parse", "HEAD");
  const save = async (name: string, parents: string[] = [base]) => {
    const file = await git(template, ["hash-object", "-w", "--stdin"], { input: `${name}\n` });
    const inner = await git(template, ["hash-object", "-w", "--stdin"], { input: `in ${name}\n` });
    const folder = await git(template, ["mktree"], { input: `100644 blob ${inner}\tinner\n` });
    const tree = await git(template, ["mktree"], {
      input: `100644 blob ${file}\tfile\n040000 tree ${folder}\tfolder\n`,
    });
    const commit = await run(
      "commit-tree",
      tree,
      "-m",
      name,
      ...parents.flatMap((sha) => ["-p", sha]),
    );
    return { commit, file, folder };
  };
  const lose = (sha: string) =>
    rmSync(join(template, ".git", "objects", sha.slice(0, 2), sha.slice(2)));
  other = (await save("another save")).commit;
  for (const side of SIDES) {
    const of = (commit: Commit, sha: string) => shas.set(`${side}:${commit}`, sha);
    of("whole", (await save(`${side} whole`)).commit);
    const gone = await save(`${side} gone`);
    of("gone", gone.commit);
    lose(gone.commit);
    const noFile = await save(`${side} without a file`);
    of("without a file", noFile.commit);
    lose(noFile.file);
    const noFolder = await save(`${side} without a folder`);
    of("without a folder", noFolder.commit);
    lose(noFolder.folder);
    const parent = await save(`${side} parent`);
    of("without its parent", (await save(`${side} child`, [base, parent.commit])).commit);
    lose(parent.commit);
    of("a file's id", (await save(`${side} file`)).file);
    const tagged = await save(`${side} tagged`);
    of(
      "a tag's id",
      await git(template, ["mktag"], {
        input: `object ${tagged.commit}\ntype commit\ntag ${side}\ntagger Test <test@localhost> 0 +0000\n\nsaved\n`,
      }),
    );
  }
});

const shaOf = (side: string, commit: Commit): string => {
  const sha = shas.get(`${side}:${commit}`);
  if (!sha) throw new Error(`no ${commit} save for ${side}`);
  return sha;
};

/** Every file of the repository that says where something points: refs, HEAD, the index, logs and locks. */
function pointers(repo: string): Record<string, string> {
  const gitDir = join(repo, ".git");
  const found: Record<string, string> = {};
  const read = (path: string) => {
    found[path] = readFileSync(join(gitDir, path)).toString("base64");
  };
  for (const entry of readdirSync(gitDir, { withFileTypes: true }))
    if (entry.isFile()) read(entry.name);
  for (const area of ["refs", "logs"])
    for (const entry of readdirSync(join(gitDir, area), { recursive: true, withFileTypes: true }))
      if (entry.isFile()) read(join(entry.parentPath, entry.name).slice(gitDir.length + 1));
  return found;
}

const line = (text: string) => Buffer.from(`${text}\n`).toString("base64");

/** Lays the saves' refs in a copy of the template, launches the repair's git part and reads every pointer after. */
async function launch(repo: string, saves: readonly Save[]) {
  const gitDir = join(repo, ".git");
  rmSync(join(gitDir, "refs", "infinitary"), { recursive: true, force: true });
  rmSync(join(gitDir, "packed-refs"), { force: true });
  const write = (ref: string, text: string) => {
    mkdirSync(dirname(join(gitDir, ref)), { recursive: true });
    writeFileSync(join(gitDir, ref), `${text}\n`);
  };
  const packed: string[] = [];
  const later: (() => void)[] = [];
  const named = new Map<string, string>();
  const expected: string[] = [];
  for (const [index, { commit, ref }] of saves.entries()) {
    const side = SIDES[index] ?? "a";
    const name = refOf(side);
    const sha = shaOf(side, commit);
    named.set(name, sha);
    if (ref.startsWith("missing") && commit === "whole") expected.push(name);
    if (ref === "missing, with an empty folder in its place")
      mkdirSync(join(gitDir, name), { recursive: true });
    else if (ref === "at the recorded commit") write(name, sha);
    else if (ref === "at the recorded commit, packed") packed.push(`${sha} ${name}`);
    else if (ref === "at another commit") write(name, other);
    else if (ref === "at another commit, packed") packed.push(`${other} ${name}`);
    else if (ref === "made meanwhile at another commit") later.push(() => write(name, other));
    else if (ref === "a link to a missing branch") write(name, "ref: refs/heads/not-there");
    else if (ref === "unreadable") write(name, "not a commit");
  }
  if (packed.length)
    writeFileSync(
      join(gitDir, "packed-refs"),
      `# pack-refs with: peeled fully-peeled sorted \n${packed.sort().join("\n")}\n`,
    );
  const before = pointers(repo);
  if (later.length)
    meanwhile.set(repo, () => {
      for (const write of later) write();
      Object.assign(before, pointers(repo));
    });
  const { made } = await makeMissingRefs(repo, named);
  // The other program writes whether or not the repair came to write.
  meanwhile.get(repo)?.();
  meanwhile.delete(repo);
  const wanted = { ...before };
  for (const name of expected) wanted[name] = line(named.get(name) ?? "");
  return { made, expected: expected.length, after: pointers(repo), wanted };
}

/** Runs every case, a few repositories at once, and answers the ones that broke the rule. */
async function broken(cases: readonly (readonly Save[])[]) {
  const left = [...cases];
  const wrong: unknown[] = [];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const repo = join(scratchDir("infinitary-saved-refs-"), "project");
      cpSync(template, repo, { recursive: true });
      for (let saves = left.pop(); saves; saves = left.pop()) {
        const { made, expected, after, wanted } = await launch(repo, saves);
        if (made !== expected || JSON.stringify(sorted(after)) !== JSON.stringify(sorted(wanted)))
          wrong.push({ saves, made, expected, after, wanted });
      }
    }),
  );
  return wrong;
}

const sorted = (record: Record<string, string>) =>
  Object.entries(record).sort(([one], [two]) => (one < two ? -1 : 1));

describe("saved work named again", () => {
  it("makes a missing ref of a commit git holds whole and changes nothing else, in every state of one save", async () => {
    const cases = COMMITS.flatMap((commit) => REFS.map((ref) => [{ commit, ref }]));
    expect(cases).toHaveLength(63);
    expect(await broken(cases)).toEqual([]);
  });

  it("judges each save on its own, in every ordered pair of states", async () => {
    const states = (["whole", "gone", "without a file", "a file's id"] as const).flatMap((commit) =>
      (
        [
          "missing",
          "at the recorded commit",
          "at another commit",
          "made meanwhile at another commit",
        ] as const
      ).map((ref) => ({ commit, ref })),
    );
    const cases = states.flatMap((one) => states.map((two) => [one, two]));
    expect(cases).toHaveLength(256);
    expect(await broken(cases)).toEqual([]);
  });

  it("leaves a project git can still copy whole, with saves it cannot use beside good ones", async () => {
    const repo = join(scratchDir("infinitary-saved-refs-"), "project");
    cpSync(template, repo, { recursive: true });
    const named = new Map(
      COMMITS.flatMap((commit, index) =>
        SIDES.map((side): [string, string] => [refOf(`${side}${index}`), shaOf(side, commit)]),
      ),
    );
    expect(await makeMissingRefs(repo, named)).toEqual({ made: 2, left: 12 });
    const bundle = join(dirname(repo), "all.bundle");
    await git(repo, ["bundle", "create", bundle, "--all"]);
    expect((await git(repo, ["bundle", "list-heads", bundle])).split("\n").sort()).toEqual(
      [
        `${await git(repo, ["rev-parse", "HEAD"])} HEAD`,
        `${await git(repo, ["rev-parse", "HEAD"])} refs/heads/main`,
        `${shaOf("a", "whole")} ${refOf("a0")}`,
        `${shaOf("b", "whole")} ${refOf("b0")}`,
      ].sort(),
    );
  });

  // Git 2.43, which Ubuntu 24.04 has, replaces such a link where a newer git refuses.
  it("asks git for no ref at a name that holds a link to a missing branch", async () => {
    const repo = join(scratchDir("infinitary-saved-refs-"), "project");
    cpSync(template, repo, { recursive: true });
    const link = join(repo, ".git", refOf("a"));
    mkdirSync(dirname(link), { recursive: true });
    writeFileSync(link, "ref: refs/heads/not-there\n");
    let asked = false;
    meanwhile.set(repo, () => {
      asked = true;
    });
    const made = await makeMissingRefs(repo, new Map([[refOf("a"), shaOf("a", "whole")]]));
    expect({ ...made, asked, link: readFileSync(link, "utf8") }).toEqual({
      made: 0,
      left: 1,
      asked: false,
      link: "ref: refs/heads/not-there\n",
    });
  });

  it("hands git no name from the record but a saved-work ref's", async () => {
    const repo = join(scratchDir("infinitary-saved-refs-"), "project");
    cpSync(template, repo, { recursive: true });
    const sha = shaOf("a", "whole");
    const before = pointers(repo);
    const logged: string[] = [];
    await nameSavedWorkAgain({
      page: async () => ({
        saves: [
          { repoId: "p", ref: "refs/heads/made", sha },
          { repoId: "p", ref: "refs/infinitary/kept/../../heads/made", sha },
          { repoId: "p", ref: `refs/infinitary/kept/a ${sha}\ncreate refs/heads/made`, sha },
          { repoId: "p", ref: refOf("a"), sha: `${sha}\ncreate refs/heads/made ${sha}` },
          { repoId: "p", ref: refOf("a"), sha: "HEAD" },
          { repoId: "p", ref: refOf("b"), sha },
        ],
        next: null,
      }),
      folderOf: () => repo,
      signal: new AbortController().signal,
      log: (text) => logged.push(text),
    });
    expect(pointers(repo)).toEqual({ ...before, [refOf("b")]: line(sha) });
    expect(logged).toEqual([`[workspace] saved work named again in ${repo}: 1 made, 0 left`]);
    expect(existsSync(join(repo, ".git", "refs", "heads", "made"))).toBe(false);
  });
});

const DAY = 24 * 60 * 60 * 1000;
const PROGRAMS = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();

/**
 * Git's programs, with a cleanup run from here stopped before the nth command
 * of it, itself the first, until `go` is in the folder `RACE` names.
 */
function stoppableGit(): string {
  const dir = scratchDir("infinitary-saved-refs-git-");
  for (const name of readdirSync(PROGRAMS))
    if (name !== "git") symlinkSync(join(PROGRAMS, name), join(dir, name));
  const script = `#!/bin/sh
n=$(($(cat "$RACE/count" 2>/dev/null || echo 0) + 1))
echo $n > "$RACE/count"
if [ "$n" = "$STOP_AT" ]; then
  touch "$RACE/stopped"
  while [ ! -e "$RACE/go" ]; do sleep 0.02; done
fi
exec "${join(PROGRAMS, "git")}" "$@"
`;
  writeFileSync(join(dir, "git"), script, { mode: 0o755 });
  return dir;
}

/** A project whose cleanup is due, holding a save no ref has named for longer than git keeps one. */
async function dueForCleanup(): Promise<{ project: string; save: string }> {
  const project = scratchDir("infinitary-saved-refs-due-");
  const run = (...args: string[]) => git(project, ["-c", "maintenance.auto=false", ...args]);
  await run("init", "--quiet", "--initial-branch=main");
  for (const [name, value] of [
    ["user.name", "Test"],
    ["user.email", "test@localhost"],
    // A person can turn the cleanup off for every project (`git config --global`).
    ["maintenance.auto", "true"],
    ["gc.autoPackLimit", "1"],
    // Git 2.54's default one drops old history on a schedule of its own.
    ["maintenance.strategy", "gc"],
  ] as const)
    await run("config", name, value);
  await run("commit", "--quiet", "--allow-empty", "-m", "first");
  const file = await git(project, ["hash-object", "-w", "--stdin"], { input: "saved\n" });
  const tree = await git(project, ["mktree"], { input: `100644 blob ${file}\tfile\n` });
  const save = await run("commit-tree", tree, "-p", "HEAD", "-m", "save");
  await run("update-ref", refOf("a"), save);
  await run("repack", "-a", "-d", "--quiet");
  await run("update-ref", "-d", refOf("a"));
  const packs = join(project, ".git", "objects", "pack");
  const monthAgo = new Date(Date.now() - 30 * DAY);
  for (const name of readdirSync(packs)) utimesSync(join(packs, name), monthAgo, monthAgo);
  for (const message of ["second", "third"]) {
    await run("commit", "--quiet", "--allow-empty", "-m", message);
    await run("repack", "-d", "--quiet");
  }
  return { project, save };
}

// INF-13489: main came to run git's cleanup after each fetch, and a launch
// fetches. A ref made midway through a cleanup named a commit git then
// deleted, and every later cleanup of the project failed.
describe("saved work named again beside git's cleanup", () => {
  it("never leaves a ref whose commit a cleanup deletes, at whichever of its steps the repair comes", async () => {
    const due = await dueForCleanup();
    const programs = stoppableGit();
    const ref = refOf("a");
    const steps: string[] = [];
    for (let stopAt = 1, stopped = true; stopped; stopAt += 1) {
      const project = join(scratchDir("infinitary-saved-refs-"), "project");
      cpSync(due.project, project, { recursive: true, preserveTimestamps: true });
      const race = scratchDir("infinitary-saved-refs-race-");
      const cleanup = spawn(
        join(programs, "git"),
        ["-C", project, "-c", "gc.autoDetach=false", "maintenance", "run", "--auto", "--quiet"],
        {
          env: { ...process.env, GIT_EXEC_PATH: programs, RACE: race, STOP_AT: `${stopAt}` },
          stdio: "ignore",
        },
      );
      const ended = new Promise((done) => cleanup.once("close", done));
      await vi.waitFor(
        () => expect(existsSync(join(race, "stopped")) || cleanup.exitCode !== null).toBe(true),
        { timeout: 10_000, interval: 20 },
      );
      stopped = existsSync(join(race, "stopped"));
      const said = await makeMissingRefs(project, new Map([[ref, due.save]])).then(
        ({ made }) => `${made} made`,
        (caught: Error) => caught.message,
      );
      writeFileSync(join(race, "go"), "");
      await ended;
      const kept = await git(project, ["cat-file", "-e", due.save]).then(
        () => "kept",
        () => "deleted",
      );
      const named = await git(project, ["for-each-ref", "--format=%(objectname)", ref]);
      steps.push(`${said}, its commit ${kept}${named ? ` and named ${named}` : ""}`);
      // Git's own cleanup reads every ref, and fails on one that names nothing.
      await git(project, ["gc", "--quiet"]);
    }
    const during = steps.slice(1, -1);
    expect(during.length).toBeGreaterThan(2);
    expect(steps).toEqual([
      `1 made, its commit kept and named ${due.save}`,
      ...during.map(() => "git is cleaning up there, its commit deleted"),
      "0 made, its commit deleted",
    ]);
  });

  it.each(["gc.pid", "objects/maintenance.lock"])(
    "passes over a project from the moment %s is there, and not once it is a day old",
    async (lock) => {
      const repo = join(scratchDir("infinitary-saved-refs-"), "project");
      cpSync(template, repo, { recursive: true });
      const named = new Map([[refOf("a"), shaOf("a", "whole")]]);
      const path = join(repo, ".git", lock);
      whileChecked.set(repo, () => writeFileSync(path, ""));
      await expect(makeMissingRefs(repo, named)).rejects.toThrow("git is cleaning up there");
      whileChecked.delete(repo);
      await expect(makeMissingRefs(repo, named)).rejects.toThrow("git is cleaning up there");
      expect(await git(repo, ["for-each-ref", "refs/infinitary"])).toBe("");
      const dayAgo = new Date(Date.now() - DAY);
      utimesSync(path, dayAgo, dayAgo);
      expect(await makeMissingRefs(repo, named)).toEqual({ made: 1, left: 0 });
    },
  );

  // INF-24275: the app's own packing deletes nothing, and one the app quit during leaves its lock.
  it("names a save while the app packs the project, and not once git's own cleanup has the lock", async () => {
    const { project, save } = await dueForCleanup();
    const nameIt = () => makeMissingRefs(project, new Map([[refOf("a"), save]]));
    let said: unknown;
    await cleanUp(join(project, ".git"), {
      run: async (args, options) => {
        if (args.includes("pack-objects") && !said) said = await nameIt();
        return git(project, args, options);
      },
      queued: (prune) => prune(),
    });
    expect(said).toEqual({ made: 1, left: 0 });
    await git(project, ["update-ref", "-d", refOf("a")]);
    writeFileSync(join(project, ".git/gc.pid"), `${process.pid} ${hostname()}`);
    await expect(nameIt()).rejects.toThrow("git is cleaning up there");
  });
});
