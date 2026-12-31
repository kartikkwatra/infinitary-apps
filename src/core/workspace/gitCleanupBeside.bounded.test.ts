import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import { cleanUp } from "./gitCleanup";
import { mergePacks, type RunGit } from "./gitPacking";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** Hears each file the cleanup of a git folder is about to change there, before it does. */
const heard = vi.hoisted(() => new Map<string, (step: string, path: string) => Promise<void>>());
/** What another program does to a file once the cleanup has looked at it. */
const onceLookedAt = vi.hoisted(() => new Map<string, () => void>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  const before = async (step: string, path: unknown) => {
    for (const [gitFolder, hear] of heard)
      if (
        String(path).startsWith(`${gitFolder}/`) &&
        (step !== "remove" || existsSync(String(path)))
      )
        await hear(step, String(path));
  };
  const hearing =
    <A extends unknown[], R>(step: string, act: (...given: A) => Promise<R>) =>
    async (...given: A): Promise<R> => {
      await before(step, given[0]);
      return act(...given);
    };
  return {
    ...real,
    stat: (path: string) => real.stat(path).finally(() => onceLookedAt.get(path)?.()),
    mkdtemp: hearing("make", real.mkdtemp as (path: string) => Promise<string>),
    writeFile: hearing("write", real.writeFile as (path: string) => Promise<void>),
    rename: hearing("place", real.rename),
    rm: hearing("remove", real.rm),
    utimes: hearing("touch", real.utimes),
    open: async (...given: Parameters<typeof Fs.open>) => {
      const opened = await real.open(...given);
      const sync = opened.sync.bind(opened);
      opened.sync = async () => {
        await before("sync", given[0]);
        await sync();
      };
      return opened;
    },
  };
});

vi.setConfig({ testTimeout: 50_000 });

/*
 * The rule, from the captain's words for INF-24275: the app's own git cleanup
 * never deletes the last copy of a commit, folder or file, whatever other git
 * cleanup runs beside it and however that one ends. INF-24269 found the loss:
 * the app deleted loose commits because another cleanup's unfinished pack held
 * them, and that pack went with its cleanup.
 */

const PROGRAMS = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();

/** Git as a person runs it, starting no cleanup by itself. */
const byHand = (dir: string, args: string[], input?: string): string =>
  execFileSync(
    "git",
    [
      ...["-c", "maintenance.auto=false", "-c", "user.name=Cleanup Test"],
      ...["-c", "user.email=cleanup@test", "-C", dir, ...args],
    ],
    { encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"] },
  ).trim();

/** What must read afterwards, by its object name. */
type Held = Map<string, string>;
type Project = {
  /** The project, over git's limits for loose files and for packs. */
  dir: string;
  /** Everything a branch, a remote-tracking branch, a tag or kept work names. */
  named: Held;
  /** What nothing names, loose, packed or among git's own old unnamed objects. */
  unnamed: Held;
};
let made: Project;

/** A file version whose name starts with 17, the one folder git counts loose files in. */
function counted(nth: number): string {
  for (let at = 0, found = 0; ; at += 1) {
    const text = `counted ${at}\n`;
    if (createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex").startsWith("17"))
      if (found++ === nth) return text;
  }
}

beforeAll(() => {
  const root = realpathSync(scratchDir("infinitary-cleanup-beside-"));
  const [origin, dir] = [join(root, "origin"), join(root, "project")];
  byHand(root, ["init", "--quiet", "--initial-branch=main", origin]);
  const commit = (where: string, message: string) => {
    mkdirSync(join(where, message), { recursive: true });
    writeFileSync(join(where, message, "file"), `the file of ${message}\n`);
    byHand(where, ["add", "."]);
    byHand(where, ["commit", "--quiet", "-m", message]);
  };
  commit(origin, "first");
  byHand(root, ["clone", "--quiet", origin, dir]);
  for (const [name, value] of [
    // A person can turn it off for every project (`git config --global`), as on the Macs INF-24269 worked on.
    ["maintenance.auto", "true"],
    ["fetch.unpackLimit", "1"],
    ["gc.auto", "1"],
    ["gc.autoPackLimit", "1"],
    ["gc.autoDetach", "false"],
    ["maintenance.strategy", "gc"],
  ] as const)
    byHand(dir, ["config", name, value]);

  const unnamed: Held = new Map();
  const unnamedCommit = (what: string) => {
    const file = byHand(dir, ["hash-object", "-w", "--stdin"], `${what}\n`);
    const tree = byHand(dir, ["mktree"], `100644 blob ${file}\tfile\n`);
    const tip = byHand(dir, ["commit-tree", tree, "-p", "HEAD", "-m", what]);
    for (const [kind, name] of Object.entries({ file, tree, tip }))
      unnamed.set(name, `${what} ${kind}`);
    return tip;
  };
  // In a pack of git's own for what nothing names, whose `.mtimes` hold each one's age.
  unnamedCommit("old and unnamed");
  byHand(dir, ["repack", "-d", "-l", "--quiet", "--cruft", "--cruft-expiration=never"]);
  // In an ordinary pack.
  byHand(dir, ["branch", "gone", unnamedCommit("packed and unnamed")]);
  byHand(dir, ["repack", "-d", "-l", "--quiet"]);
  byHand(dir, ["branch", "-D", "gone"]);
  // In a pack a person marked to be kept.
  byHand(dir, ["switch", "--quiet", "--create", "marked"]);
  commit(dir, "marked");
  const before = new Set(readdirSync(join(dir, ".git/objects/pack")));
  byHand(dir, ["repack", "-d", "-l", "--quiet"]);
  for (const name of readdirSync(join(dir, ".git/objects/pack")))
    if (name.endsWith(".pack") && !before.has(name))
      writeFileSync(join(dir, ".git/objects/pack", name.replace(/pack$/, "keep")), "a person's\n");
  // In the packs fetches left.
  byHand(dir, ["switch", "--quiet", "main"]);
  for (const message of ["second", "third"]) {
    commit(origin, message);
    byHand(dir, ["fetch", "--quiet", "origin"]);
  }
  byHand(dir, ["merge", "--quiet", "--ff-only", "origin/main"]);
  // Loose, as commits made in the project are.
  for (const branch of ["unpushed", "pushed", "kept"]) {
    byHand(dir, ["switch", "--quiet", "--create", branch, "main"]);
    for (const nth of [1, 2]) commit(dir, `${branch}-${nth}`);
  }
  byHand(dir, ["push", "--quiet", "origin", "pushed"]);
  byHand(dir, ["switch", "--quiet", "main"]);
  byHand(dir, ["update-ref", "refs/infinitary/kept/INF-1", "kept"]);
  byHand(dir, ["branch", "-D", "kept"]);
  unnamedCommit("loose and unnamed");
  for (const nth of [0, 1])
    unnamed.set(byHand(dir, ["hash-object", "-w", "--stdin"], counted(nth)), `counted ${nth}`);

  const named: Held = new Map();
  for (const ref of byHand(dir, ["for-each-ref", "--format=%(refname)"]).split("\n"))
    for (const line of byHand(dir, ["rev-list", "--objects", ref]).split("\n")) {
      const [name = "", path = ""] = line.split(" ");
      named.set(name, `${ref} ${path || "commit or top folder"}`);
    }
  expect([...named.values()].join("\n")).toMatch(/refs\/remotes\/origin\/pushed/);
  made = { dir, named, unnamed };
});

function copyOfProject(project = made.dir): { dir: string; gitFolder: string } {
  const dir = join(realpathSync(scratchDir("infinitary-cleanup-beside-")), "project");
  cpSync(project, dir, { recursive: true, preserveTimestamps: true });
  return { dir, gitFolder: join(dir, ".git") };
}

/** Those of `held` the project no longer reads. */
async function lost(dir: string, held: Held): Promise<string[]> {
  const told = await git(dir, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
    input: [...held.keys()].map((name) => `${name}\n`).join(""),
  });
  return told
    .split("\n")
    .flatMap((line) =>
      line.endsWith(" missing") ? [held.get(line.split(" ")[0] ?? "") ?? line] : [],
    );
}

/**
 * Git's programs, where the first `HOLD` command waits, at its end or `BEFORE`
 * it, until `go` is in the folder `RACE` names. A repack held at the end has
 * its first pack in place under its temporary name, and has yet to give it a
 * lasting one. One held before has listed the packs it is to replace.
 */
let programs = "";
beforeAll(() => {
  programs = scratchDir("infinitary-cleanup-beside-git-");
  for (const name of readdirSync(PROGRAMS))
    if (name !== "git") symlinkSync(join(PROGRAMS, name), join(programs, name));
  const script = `#!/bin/sh
hold() {
  mkdir "$RACE/held" 2>/dev/null || return
  while [ -d "$RACE" ] && [ ! -e "$RACE/go" ]; do sleep 0.02; done
}
case " $* " in
*" $HOLD "*)
  [ -z "$BEFORE" ] || hold
  "${join(PROGRAMS, "git")}" "$@"
  ended=$?
  hold
  exit $ended;;
esac
exec "${join(PROGRAMS, "git")}" "$@"
`;
  writeFileSync(join(programs, "git"), script, { mode: 0o755 });
});

/** Each other cleanup: git's own automatic one, and what a person can type. */
const OTHERS = {
  "git's automatic cleanup": {
    args: ["maintenance", "run", "--auto", "--quiet"],
    hold: "pack-objects",
  },
  "git gc": { args: ["gc", "--quiet"], hold: "pack-objects" },
  "git repack -d --cruft": {
    args: ["repack", "-d", "-l", "--quiet", "--cruft", "--cruft-expiration=2.weeks.ago"],
    hold: "pack-objects",
  },
  "git repack -d": { args: ["repack", "-d", "--quiet"], hold: "pack-objects" },
  "git repack -A -d": { args: ["repack", "-A", "-d", "--quiet"], hold: "pack-objects" },
  // The strategy git 2.54 has by default. An older git's is the other, whatever this says.
  "git's automatic cleanup by the geometric strategy": {
    args: ["-c", "maintenance.strategy=geometric", "maintenance", "run", "--auto", "--quiet"],
    hold: "pack-objects",
  },
  "git repack -a -d": { args: ["repack", "-a", "-d", "--quiet"], hold: "pack-objects" },
  "git repack -d --geometric=2": {
    args: ["repack", "-d", "--quiet", "--geometric=2"],
    hold: "pack-objects",
  },
  "git maintenance run --task=loose-objects": {
    args: ["maintenance", "run", "--quiet", "--task=loose-objects"],
    hold: "pack-objects",
  },
  "git maintenance run --task=incremental-repack": {
    args: ["maintenance", "run", "--quiet", "--task=incremental-repack"],
    hold: "multi-pack-index write",
  },
} as const;
type Other = keyof typeof OTHERS;
/**
 * Git's own rule, with the app or without it: this one deletes every packed
 * object nothing names, whatever its age (`git help repack`, "-a").
 */
const DROPS_UNNAMED: readonly Other[] = ["git repack -a -d"];

class Beside {
  private readonly race = scratchDir("infinitary-cleanup-beside-race-");
  private readonly program: ChildProcess;
  private readonly ended: Promise<unknown>;

  constructor(dir: string, other: Other, before = "") {
    const { args, hold } = OTHERS[other];
    this.program = spawn(join(programs, "git"), ["-C", dir, ...args], {
      env: { ...process.env, GIT_EXEC_PATH: programs, RACE: this.race, HOLD: hold, BEFORE: before },
      stdio: "ignore",
      detached: true,
    });
    this.ended = new Promise((done) => this.program.once("close", done));
  }

  /** Resolves with the other half done, or at its end where it had nothing to hold at. */
  async halfDone(): Promise<boolean> {
    const held = () => existsSync(join(this.race, "held"));
    await vi.waitFor(() => expect(held() || this.over).toBe(true), { interval: 10 });
    return held();
  }

  private get over(): boolean {
    return this.program.exitCode !== null || this.program.signalCode !== null;
  }

  async finish(): Promise<void> {
    writeFileSync(join(this.race, "go"), "");
    await this.ended;
  }

  /** As a person's Ctrl-C or a shutdown ends it: git's own handler then clears what it wrote. */
  async stop(): Promise<void> {
    if (!this.over && this.program.pid) process.kill(-this.program.pid, "SIGTERM");
    await this.finish();
  }
}

const READS = ["config", "version", "count-objects"];
/** Git's answers on the project's settings and its own version, the same in every copy of the project. */
const answers = new Map<string, Promise<string>>();

/** Runs the app's cleanup on a project, telling `at` of each command and file change before it. */
async function appCleansUp(
  gitFolder: string,
  {
    at,
    through = (args, options) => git(gitFolder, args, options),
  }: { at?: (step: string, path?: string) => Promise<void> | void; through?: RunGit } = {},
): Promise<void> {
  if (at)
    heard.set(gitFolder, async (step, path) => {
      const name = basename(path)
        .replace(/^[0-9a-f]{38}$/, "a loose file")
        .replace(/^.*[0-9a-f]{40}/, "a pack's ")
        .replace(/^tmp_infinitary_.*/, "the workplace");
      await at(`${step} ${name}`, path);
    });
  try {
    await cleanUp(gitFolder, {
      run: async (args, options) => {
        const [command = ""] = args.filter((word, nth) => word !== "-c" && args[nth - 1] !== "-c");
        if (at && !READS.includes(command)) await at(`git ${command}`);
        if (command !== "config" && command !== "version") return through(args, options);
        const asked = args.join(" ");
        const answer = answers.get(asked) ?? through(args, options);
        answers.set(asked, answer);
        return answer;
      },
      queued: (prune) => prune(),
    });
  } finally {
    if (at) heard.delete(gitFolder);
  }
}

const looseFiles = (gitFolder: string) =>
  readdirSync(join(gitFolder, "objects"))
    .filter((name) => /^[0-9a-f]{2}$/.test(name))
    .flatMap((name) => readdirSync(join(gitFolder, "objects", name)).map((rest) => name + rest))
    .toSorted();
const inPackFolder = (gitFolder: string) => readdirSync(join(gitFolder, "objects/pack")).toSorted();

/** A process number no computer gives, so that of a process that is gone. */
const GONE = 2 ** 31 - 1;

/** Runs each case, a few at once. */
async function each<T>(cases: readonly T[], run: (one: T) => Promise<void>): Promise<void> {
  const left = [...cases];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let one = left.shift(); one !== undefined; one = left.shift()) await run(one);
    }),
  );
}

/**
 * The moments of the app's cleanup: before each step, where of steps that
 * repeat, one for each file it removes, only the first and the last count.
 */
async function moments(project = made.dir): Promise<{ nth: number; step: string }[]> {
  const steps: string[] = [];
  await appCleansUp(copyOfProject(project).gitFolder, { at: (step) => void steps.push(step) });
  // The loose files go into a pack first, and then the packs are merged.
  const merge = steps.indexOf("git pack-objects", steps.indexOf("git pack-objects") + 1);
  expect(merge).toBeGreaterThan(0);
  const passes = [steps.slice(0, merge), steps.slice(merge)];
  return passes.flatMap((pass, second) =>
    pass.flatMap((step, nth) =>
      pass.indexOf(step) === nth || pass.lastIndexOf(step) === nth
        ? [{ nth: nth + (second ? merge : 0), step: `${step} (${nth} of pass ${second + 1})` }]
        : [],
    ),
  );
}

/** Does `then` before the `nth` step of a cleanup. */
const atStep = (nth: number, then: () => Promise<void> | void) => {
  let count = -1;
  return async () => {
    count += 1;
    if (count === nth) await then();
  };
};

const ENDS = ["finishes", "is stopped part-way"] as const;

describe("the app's git cleanup beside another", () => {
  it.each(
    Object.keys(OTHERS).flatMap((other) => ENDS.map((end) => [other as Other, end] as const)),
  )("loses nothing where %s is half done when it starts, and then %s", async (other, end) => {
    const { dir, gitFolder } = copyOfProject();
    const beside = new Beside(dir, other);
    await beside.halfDone();
    await appCleansUp(gitFolder);
    await (end === "finishes" ? beside.finish() : beside.stop());
    expect(await lost(dir, made.named)).toEqual([]);
  });

  // With nothing held, slowed or stopped, INF-24269 lost 3,000 commits so in each of three runs: git's
  // cleanup reads the loose files for a second pack, fails where one goes meanwhile, and drops its first.
  it("loses nothing where git's automatic cleanup reads the loose files beside it, and nothing stops either", async () => {
    const dir = join(realpathSync(scratchDir("infinitary-cleanup-beside-")), "project");
    cpSync(made.dir, dir, { recursive: true });
    const gitFolder = join(dir, ".git");
    const history = Array.from({ length: 1_000 }, (_, nth) => {
      const [text, message] = [`the file at ${nth}\n`, `work ${nth}`];
      return `commit refs/heads/work\ncommitter A <a@example.com> ${1798600000 + nth} +0000\ndata ${message.length}\n${message}\nM 100644 inline file\ndata ${text.length}\n${text}\n`;
    });
    byHand(dir, ["-c", "fastimport.unpackLimit=10000", "fast-import", "--quiet"], history.join(""));
    const before = looseFiles(gitFolder).length;
    expect(before).toBeGreaterThan(3_000);
    const beside = new Beside(dir, "git's automatic cleanup");
    expect(await beside.halfDone()).toBe(true);
    let over = false;
    const app = appCleansUp(gitFolder).finally(() => {
      over = true;
    });
    while (!over && looseFiles(gitFolder).length === before) await setImmediate();
    await beside.finish();
    await app;
    expect(byHand(dir, ["rev-list", "--count", "work"])).toBe("1000");
    expect(byHand(dir, ["rev-list", "--objects", "work"]).split("\n")).toHaveLength(3_000);
  });

  it.each(
    Object.keys(OTHERS).flatMap((other) =>
      (["ends there", "ends after it", "is stopped after it"] as const).map(
        (end) => [other as Other, end] as const,
      ),
    ),
  )("loses nothing where %s starts at any of its steps, and %s", async (other, end) => {
    const wrong: string[] = [];
    const steps = await moments();
    await each(steps, async ({ nth, step }) => {
      const { dir, gitFolder } = copyOfProject();
      let beside: Beside | undefined;
      await appCleansUp(gitFolder, {
        at: atStep(nth, async () => {
          beside = new Beside(dir, other);
          await beside.halfDone();
          if (end === "ends there") await beside.finish();
        }),
        // One that finds its packs gone may give up: the next fetch cleans up again.
      }).catch(() => {});
      await (end === "is stopped after it" ? beside?.stop() : beside?.finish());
      const held = [...made.named, ...(DROPS_UNNAMED.includes(other) ? [] : made.unnamed)];
      for (const what of await lost(dir, new Map(held))) wrong.push(`${step}: ${what}`);
    });
    expect(steps.length).toBeGreaterThan(20);
    expect(wrong).toEqual([]);
  });

  // A repack passes over what a pack marked `.keep` holds, as the app's new one is for a while, and
  // deletes each pack it listed while that was not marked. So the app's new one may be none a repack
  // can have listed, even where a cleanup that failed has written a pack of the same objects before.
  it.each([
    "git repack -d --cruft",
    "git repack -d",
    "git repack -A -d",
    "git repack -a -d",
    "git repack -d --geometric=2",
  ] as const)(
    "loses nothing where %s has listed the packs a failed cleanup left, and runs at any of its steps",
    async (other) => {
      const left = copyOfProject();
      const before = looseFiles(left.gitFolder);
      await expect(
        appCleansUp(left.gitFolder, {
          at: (step) => {
            if (step === "sync pack") throw new Error("a full disk");
          },
        }),
      ).rejects.toThrow("a full disk");
      expect(looseFiles(left.gitFolder)).toEqual(before);
      const wrong: string[] = [];
      await each(await moments(left.dir), async ({ nth, step }) => {
        const { dir, gitFolder } = copyOfProject(left.dir);
        const beside = new Beside(dir, other, "its first pack");
        expect(await beside.halfDone()).toBe(true);
        await appCleansUp(gitFolder, { at: atStep(nth, () => beside.finish()) }).catch(() => {});
        const held = [...made.named, ...(DROPS_UNNAMED.includes(other) ? [] : made.unnamed)];
        for (const what of await lost(dir, new Map(held))) wrong.push(`${step}: ${what}`);
      });
      expect(wrong).toEqual([]);
    },
  );

  it.each(["ends well", "fails before it packs"])(
    "loses nothing where another Infinitary that sees no lock cleans up at any of its steps, and %s",
    async (end) => {
      const wrong: string[] = [];
      await each(await moments(), async ({ nth, step }) => {
        const { dir, gitFolder } = copyOfProject();
        await appCleansUp(gitFolder, {
          at: atStep(nth, async () => {
            rmSync(join(gitFolder, "gc.pid"), { force: true });
            await appCleansUp(gitFolder, {
              through: async (args, options) => {
                if (end !== "ends well" && args.includes("pack-objects")) throw new Error(end);
                return git(gitFolder, args, options);
              },
            }).catch(() => {});
          }),
        }).catch(() => {});
        for (const what of await lost(dir, new Map([...made.named, ...made.unnamed])))
          wrong.push(`${step}: ${what}`);
      });
      expect(wrong).toEqual([]);
    },
  );

  it("leaves a project alone while another Infinitary cleans it up", async () => {
    const { dir, gitFolder } = copyOfProject();
    const began: string[] = [];
    let second: string[] = [];
    await appCleansUp(gitFolder, {
      at: async (step) => {
        if (step !== "git pack-objects" || began.push(step) > 1) return;
        const was = [looseFiles(gitFolder), inPackFolder(gitFolder)];
        await cleanUp(gitFolder, {
          run: (args, options) => {
            second.push(args.includes("pack-objects") ? "packs" : "");
            return git(gitFolder, args, options);
          },
          queued: (prune) => prune(),
        });
        expect([looseFiles(gitFolder), inPackFolder(gitFolder)]).toEqual(was);
      },
    });
    second = second.filter(Boolean);
    expect(second).toEqual([]);
    expect(looseFiles(gitFolder)).toEqual([]);
    expect(await lost(dir, made.named)).toEqual([]);
  });

  // Git's own test of a `gc.pid` (`lock_repo_for_gc` in its `builtin/gc.c`).
  it.each([
    ["at once after one of this computer that is gone", `${GONE} ${hostname()}`, "packs"],
    ["at a later fetch beside one that runs", `${process.pid} ${hostname()}`, "waits"],
    ["at a later fetch beside one of another computer", `${GONE} another-computer`, "waits"],
  ])("packs %s, by the process its lock names", async (_when, lock, does) => {
    const { gitFolder } = copyOfProject();
    const before = looseFiles(gitFolder);
    writeFileSync(join(gitFolder, "gc.pid"), lock);
    await appCleansUp(gitFolder);
    expect(looseFiles(gitFolder)).toEqual(does === "packs" ? [] : before);
    expect(existsSync(join(gitFolder, "gc.pid"))).toBe(does === "waits");
  });

  it("leaves the lock another cleanup takes just after the app looked for one", async () => {
    const { gitFolder } = copyOfProject();
    const before = looseFiles(gitFolder);
    const [lock, others] = [join(gitFolder, "gc.pid"), `${process.pid} ${hostname()}`];
    onceLookedAt.set(lock, () => writeFileSync(lock, others));
    await appCleansUp(gitFolder).finally(() => onceLookedAt.delete(lock));
    expect(readFileSync(lock, "utf8")).toBe(others);
    expect(looseFiles(gitFolder)).toEqual(before);
  });
});

/** The one index over all packs, which a person or git's own cleanup can write to make reads faster. */
const indexOf = (gitFolder: string) => join(gitFolder, "objects/pack/multi-pack-index");

describe("the app's git cleanup where one index lists all packs", () => {
  it.each(["is right", "names a pack that is gone"])(
    "loses nothing and leaves none that names a pack it removed, where the index %s",
    async (how) => {
      const { dir, gitFolder } = copyOfProject();
      const folder = join(gitFolder, "objects/pack");
      if (how !== "is right") {
        const held = [...made.named.keys()].filter((name) => !looseFiles(gitFolder).includes(name));
        const pack = byHand(
          dir,
          ["pack-objects", "--quiet", join(folder, "pack")],
          held.join("\n"),
        );
        byHand(dir, ["multi-pack-index", "write", `--preferred-pack=pack-${pack}.idx`]);
        for (const kind of ["pack", "idx", "rev"])
          rmSync(join(folder, `pack-${pack}.${kind}`), { force: true });
      } else byHand(dir, ["multi-pack-index", "write"]);

      await appCleansUp(gitFolder);
      expect(looseFiles(gitFolder)).toEqual([]);
      expect(existsSync(indexOf(gitFolder))).toBe(false);
      expect(await lost(dir, new Map([...made.named, ...made.unnamed]))).toEqual([]);
    },
  );

  // Git's `expire` deletes each pack such an index takes no object from, and never looks whether
  // the pack it does take them from is still there.
  it.each(["there", "once the cleanup is over"])(
    "loses nothing where git reads the packs for such an index at any step, writes it %s, and then expires by it",
    async (when) => {
      const wrong: string[] = [];
      await each(await moments(), async ({ nth, step }) => {
        const { dir, gitFolder } = copyOfProject();
        const folder = join(gitFolder, "objects/pack");
        let index: Buffer | undefined;
        await appCleansUp(gitFolder, {
          at: atStep(nth, () => {
            // As a commit does, some seconds on, with a pack that holds its file already.
            const now = new Date(Date.now() + 5_000);
            const names = inPackFolder(gitFolder);
            for (const name of names)
              if (name.endsWith(".pack") && !names.includes(name.replace(/pack$/, "keep")))
                utimesSync(join(folder, name), now, now);
            byHand(dir, ["multi-pack-index", "write"]);
            if (when === "there") return;
            index = readFileSync(indexOf(gitFolder));
            rmSync(indexOf(gitFolder));
          }),
        });
        if (index) writeFileSync(indexOf(gitFolder), index);
        // Git's own check of such an index fails where a pack it names is gone.
        else if (existsSync(indexOf(gitFolder)))
          if (spawnSync("git", ["-C", dir, "multi-pack-index", "verify"]).status !== 0)
            wrong.push(`${step}: leaves an index that is wrong`);
        // It fails over a pack that is gone only once it has deleted the others.
        spawnSync("git", ["-C", dir, "multi-pack-index", "expire"]);
        rmSync(indexOf(gitFolder), { force: true });
        for (const what of await lost(dir, new Map([...made.named, ...made.unnamed])))
          wrong.push(`${step}: ${what}`);
      });
      expect(wrong).toEqual([]);
    },
  );
});

describe("the app's git cleanup that ends midway", () => {
  it.each([
    ["the app quits or the computer goes off", true, undefined],
    ["the app quits, and so does a git repack begun just before", true, "git repack -d --cruft"],
    ["a full disk or a failure stops the step", false, undefined],
  ] as const)(
    "loses nothing at any of its steps where %s, and the next start's cleanup ends it",
    async (_how, quits, other) => {
      const wrong: string[] = [];
      await each(await moments(), async ({ nth, step }) => {
        const { dir, gitFolder } = copyOfProject();
        let count = -1;
        let beside: Beside | undefined;
        await appCleansUp(gitFolder, {
          at: async () => {
            count += 1;
            if (count === nth && other) {
              beside = new Beside(dir, other);
              await beside.halfDone();
            }
            // One that quit does nothing more, not even what it does at its end.
            if (quits ? count >= nth : count === nth) throw new Error("ended here");
          },
        }).catch(() => {});
        await beside?.stop();
        const held = new Map([...made.named, ...made.unnamed]);
        for (const what of await lost(dir, held)) wrong.push(`${step}: ${what}`);
        expect(byHand(dir, ["fsck", "--connectivity-only"])).not.toMatch(/missing|error/);

        // The process here goes on, where the app's has gone.
        const lock = join(gitFolder, "gc.pid");
        if (existsSync(lock))
          writeFileSync(lock, readFileSync(lock, "utf8").replace(/^\d+/, `${GONE}`));
        // New work makes the next one due whatever the first got done.
        for (const nth of [2, 3]) byHand(dir, ["hash-object", "-w", "--stdin"], counted(nth));
        const folder = join(gitFolder, "objects/pack/pack");
        for (const ref of ["main", "unpushed"])
          byHand(dir, ["pack-objects", "--quiet", "--revs", folder], ref);
        await appCleansUp(gitFolder);
        for (const what of await lost(dir, held)) wrong.push(`${step}, after the next: ${what}`);
        if (looseFiles(gitFolder).length > 0) wrong.push(`${step}: loose files stay`);
        // What it wrote and marked; an index without its pack can stay, which git reads as nothing.
        const kinds = inPackFolder(gitFolder).map((name) => name.replace(/^pack-[0-9a-f]+/, ""));
        const left = kinds.filter((kind) => !/^\.(idx|rev|bitmap|promisor)$/.test(kind)).toSorted();
        if (left.join() !== ".keep,.mtimes,.pack,.pack,.pack") wrong.push(`${step}: left ${left}`);
      });
      expect(wrong).toEqual([]);
    },
  );

  // INF-24275: in the built app, such a git left the project half-written files that no cleanup took away.
  it("clears what the git of an app that quit goes on to write", async () => {
    const { dir, gitFolder } = copyOfProject();
    const trace = join(scratchDir("infinitary-cleanup-beside-trace-"), "trace");
    let program: ChildProcess | undefined;
    await appCleansUp(gitFolder, {
      at: () => {
        if (program) throw new Error("the app quit");
      },
      through: async (args, options) => {
        if (!args.includes("pack-objects")) return git(gitFolder, args, options);
        program = spawn(join(PROGRAMS, "git"), ["-C", gitFolder, ...args], {
          env: { ...process.env, ...options?.env, GIT_TRACE2_EVENT: trace },
          stdio: ["pipe", "ignore", "ignore"],
        });
        // Until this ends it writes nothing.
        program.stdin?.write(options?.input ?? "");
        const begun = () => existsSync(trace) && readFileSync(trace, "utf8").includes("cmd_name");
        await vi.waitFor(() => expect(begun()).toBe(true), { interval: 10 });
        throw new Error("the app quit");
      },
    }).catch(() => {});
    const goesOn = new Promise((ended) => program?.once("close", ended));
    const lock = join(gitFolder, "gc.pid");
    writeFileSync(lock, readFileSync(lock, "utf8").replace(/^\d+/, `${GONE}`));
    await appCleansUp(gitFolder, {
      at: async (step) => {
        if (step !== "git pack-objects") return;
        program?.stdin?.end();
        await goesOn;
      },
    });
    expect(inPackFolder(gitFolder).filter((name) => name.startsWith("tmp_"))).toEqual([]);
    expect(looseFiles(gitFolder)).toEqual([]);
    expect(await lost(dir, new Map([...made.named, ...made.unnamed]))).toEqual([]);
  });
});

describe("the pack the app's git cleanup writes", () => {
  it("is on disk whole, with its index and its name, before a copy goes", async () => {
    const { dir, gitFolder } = copyOfProject();
    // A person can have git leave writing through to the system.
    byHand(dir, ["config", "core.fsync", "none"]);
    const events = join(scratchDir("infinitary-cleanup-beside-events-"), "events");
    const steps: string[] = [];
    await appCleansUp(gitFolder, {
      at: (step) => void steps.push(step),
      through: async (args, options) => {
        if (!args.includes("pack-objects")) return git(gitFolder, args, options);
        const told = await git(gitFolder, args, {
          ...options,
          env: { ...options?.env, GIT_TRACE2_EVENT: events, GIT_TEST_FSYNC: "1" },
        });
        const flushed = /"name":"hardware-flush","count":(\d+)/.exec(readFileSync(events, "utf8"));
        rmSync(events);
        // Git counts one for the pack, one for its index and one for its reverse index.
        steps.push(`flushed ${flushed?.[1]}`);
        return told;
      },
    });
    const order = steps
      .filter((step) =>
        /^(flushed|git verify|git cat|place|sync|remove a (loose|pack's \.idx))/.test(step),
      )
      .filter((step, nth, all) => step !== all[nth - 1]);
    const written = [
      "flushed 3",
      "git verify-pack",
      "git cat-file",
      "place a pack's .pack",
      "place a pack's .rev",
      "place a pack's .idx",
      "sync pack",
    ];
    expect(order).toEqual([...written, "remove a loose file", ...written, "remove a pack's .idx"]);
  });

  it.each(["lacks an object", "cannot be read whole"])(
    "takes no copy's place where it %s",
    async (how) => {
      const { gitFolder } = copyOfProject();
      const was = [looseFiles(gitFolder), inPackFolder(gitFolder)];
      await expect(
        appCleansUp(gitFolder, {
          through: async (args, options) => {
            if (!args.includes("pack-objects")) return git(gitFolder, args, options);
            const input = options?.input ?? "";
            if (how === "lacks an object")
              return git(gitFolder, args, { ...options, input: input.replace(/^.*\n/, "") });
            const told = await git(gitFolder, args, options);
            const into = args.at(-1) ?? "";
            const pack = readdirSync(join(into, "..")).find((name) => name.endsWith(".pack")) ?? "";
            const bytes = readFileSync(join(into, "..", pack));
            bytes[bytes.length >> 1] = (bytes[bytes.length >> 1] ?? 0) ^ 0xff;
            rmSync(join(into, "..", pack));
            writeFileSync(join(into, "..", pack), bytes);
            return told;
          },
        }),
      ).rejects.toThrow();
      expect([looseFiles(gitFolder), inPackFolder(gitFolder)]).toEqual(was);
    },
  );

  it("takes no more old packs' place at once than the app can hold the names of", async () => {
    const { dir, gitFolder } = copyOfProject();
    const folder = join(gitFolder, "objects/pack");
    // Each lists both objects of the project's first commit, and one more.
    for (const nth of [1, 2, 3, 4, 5, 6]) {
      const more = byHand(dir, ["hash-object", "-w", "--stdin"], `only in pack ${nth}\n`);
      byHand(
        dir,
        ["pack-objects", "--quiet", join(folder, "pack")],
        `${byHand(dir, ["rev-parse", "main", "main^{tree}"])}\n${more}\n`,
      );
    }
    const sizes = inPackFolder(gitFolder).filter((name) => name.endsWith(".idx"));
    const largest = Math.max(...sizes.map((name) => statSync(join(folder, name)).size));
    const merges: number[] = [];
    await mergePacks(
      gitFolder,
      (args, options) => {
        if (args.includes("pack-objects")) merges.push(options?.input?.split("\n").length ?? 0);
        return git(gitFolder, args, options);
      },
      { leftAlone: [], minor: 56, inOneMerge: 3 * largest },
    );
    expect(merges.length).toBeGreaterThan(1);
    expect(Math.max(...merges)).toBeLessThanOrEqual(4);
    expect(await lost(dir, new Map([...made.named, ...made.unnamed]))).toEqual([]);
  });

  it("takes the place only of what was there when it was begun", async () => {
    const { dir, gitFolder } = copyOfProject();
    const later: string[] = [];
    let packed: string[] = [];
    await appCleansUp(gitFolder, {
      at: (step) => {
        if (step !== "git pack-objects") return;
        const first = later.length === 0;
        later.push(
          ...["a", "b"].map((what) =>
            byHand(dir, ["hash-object", "-w", "--stdin"], `written ${what} at ${later.length}\n`),
          ),
        );
        if (first) return;
        const were = inPackFolder(gitFolder);
        byHand(
          dir,
          ["pack-objects", "--quiet", join(gitFolder, "objects/pack/pack")],
          `${later.join("\n")}\n`,
        );
        packed = inPackFolder(gitFolder).filter((name) => !were.includes(name));
      },
    });
    expect(looseFiles(gitFolder)).toEqual(later.toSorted());
    expect(packed).toHaveLength(3);
    expect(inPackFolder(gitFolder)).toEqual(expect.arrayContaining(packed));
  });

  it("merges the unfinished pack of a repack that died, and leaves alone one just written", async () => {
    const { dir, gitFolder } = copyOfProject();
    const folder = join(gitFolder, "objects/pack");
    /** As a repack leaves its first pack until its second is written. */
    const unfinished = (what: string) => {
      const input = byHand(dir, ["hash-object", "-w", "--stdin"], `${what}\n`);
      byHand(dir, ["pack-objects", "--quiet", join(folder, ".tmp-1-pack")], input);
      return inPackFolder(gitFolder).filter((name) => name.startsWith(".tmp-"));
    };
    const longAgo = new Date(Date.now() - 13 * 60 * 60 * 1000);
    for (const name of unfinished("a repack died"))
      utimesSync(join(folder, name), longAgo, longAgo);
    let recent: string[] | undefined;
    await appCleansUp(gitFolder, {
      at: (step) => {
        if (step !== "git pack-objects" || recent) return;
        const were = inPackFolder(gitFolder);
        recent = unfinished("a repack goes on").filter((name) => !were.includes(name));
      },
    });
    expect(recent).toHaveLength(3);
    expect(inPackFolder(gitFolder).filter((name) => name.startsWith(".tmp-"))).toEqual(recent);
    expect(await lost(dir, new Map([...made.named, ...made.unnamed]))).toEqual([]);
  });

  it("leaves packs marked .keep and git's own of old objects, and makes no object older", async () => {
    const { gitFolder } = copyOfProject();
    const folder = join(gitFolder, "objects/pack");
    const stays = inPackFolder(gitFolder)
      .filter((name) => /\.(keep|mtimes)$/.test(name))
      .flatMap((name) => [name, name.replace(/[a-z]+$/, "pack")]);
    expect(stays).toHaveLength(4);
    const read = () =>
      stays.map((name) => [readFileSync(join(folder, name)), statSync(join(folder, name)).mtimeMs]);
    const was = read();
    // Git drops an object nothing names once its file is old, or its pack; one written again counts as new.
    let last = 0;
    await appCleansUp(gitFolder, {
      at: async (step) => {
        if (!step.startsWith("remove a ") || step.endsWith(".keep")) return;
        if (last === 0) await setTimeout(20);
        last = Date.now();
      },
    });
    expect(looseFiles(gitFolder)).toEqual([]);
    expect(read()).toEqual(was);
    const [written, ...more] = inPackFolder(gitFolder).filter(
      (name) => name.endsWith(".pack") && !stays.includes(name),
    );
    expect(more).toEqual([]);
    // The disk keeps a time a little under the one it was given.
    const { mtimeMs } = statSync(join(folder, written ?? ""));
    expect(Math.round(mtimeMs)).toBeGreaterThanOrEqual(last);
    // Nor is it left dated ahead, which would keep what nothing names for longer.
    expect(Math.round(mtimeMs)).toBeLessThanOrEqual(Date.now());
  });
});
