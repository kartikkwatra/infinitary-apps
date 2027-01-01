import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, uptime } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { bundleForElectron } from "../../../tests/helpers/electronBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { DISPLAY_KEY_BYTES, xauthority } from "../displayKey";
import { lockFolder, processAlive } from "../helper/lock";
import { openDatabase } from "../storage/db";
import { acquireMoveLock, moveLockHeld, moveLockPathFor } from "../storage/moveLock";
import { isProfileRetired } from "../storage/retiredProfile";
import { recordStartAtLogin } from "../storage/startAtLoginRecord";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";
import { copyTree } from "./copy";
import { dueMove, type FolderMove, holdsSavedWork, stagedFolderFor, stagedFolders } from "./due";
import { type MoveDeps, type MoveItem, runMove, stageMove } from "./move";
import { readMoveRecord, writeMoveRecord } from "./record";

// Integration budget (docs/test-cohorts.md): real git, the system's copier,
// SQLite, a vite build and the Electron binary on scratch folders; the slowest
// case's fastest of three Mac runs is 0.588 s.
vi.setConfig({ testTimeout: 10_000 });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

/** A working copy a computer that runs work keeps for its home's task: `work/worktrees/<task>`. */
const WORK_COPY = join("work", "worktrees", "three");

/** The Claude sessions the older folder holds, by the working copy each was started in. */
const CLAUDE_SESSIONS = [
  { copy: join("worktrees", "one"), file: "s-1.jsonl" },
  { copy: WORK_COPY, file: "s-3.jsonl" },
] as const;

type World = {
  base: string;
  appData: string;
  from: string;
  to: string;
  outside: string;
  claude: string;
  move: FolderMove;
  deps: MoveDeps;
};

/**
 * An older app's folder as Firstmate 3000 leaves it: a database whose newest
 * rows are still in its write-ahead log, a project cloned into the folder
 * with a working copy, a working copy of a project kept outside, a link the
 * app makes to a working copy's skills, private sign-in files, the
 * background work's record, a working copy the work keeps for its home
 * (docs/helper.md, "Its working copies"), a Claude session started in each
 * working copy, and start at login on.
 */
function olderFolder(): World {
  const base = realpathSync(scratchDir("fm-folder-move-"));
  const appData = join(base, "Application Support");
  const from = join(appData, "firstmate-3000");
  const to = join(appData, "infinitary");
  const outside = repo(join(base, "code", "outside"));
  const claude = join(base, ".claude");
  mkdirSync(from, { recursive: true });

  const inFleet = repo(join(from, "fleet", "inside"));
  git(inFleet, "worktree", "add", "-q", "-b", "fm/task-one", join(from, "worktrees", "one"));
  git(outside, "worktree", "add", "-q", "-b", "fm/task-two", join(from, "worktrees", "two"));
  symlinkSync(outside, join(from, "fleet", "outside"));
  mkdirSync(join(from, "worktrees", "one", ".claude", "skills", "tidy"), { recursive: true });
  mkdirSync(join(from, "crewmates", "one", "sessions", "project-skills", "skills"), {
    recursive: true,
  });
  symlinkSync(
    join(from, "worktrees", "one", ".claude", "skills", "tidy"),
    join(from, "crewmates", "one", "sessions", "project-skills", "skills", "tidy"),
  );
  writeFileSync(join(from, "crewmates", "one", "sessions", "pi.jsonl"), '{"type":"session"}\n');
  mkdirSync(join(from, "accounts", "codex", "a1"), { recursive: true, mode: 0o700 });
  chmodSync(join(from, "accounts"), 0o700);
  writeFileSync(join(from, "accounts", "codex", "a1", "auth.json"), "{}\n", { mode: 0o600 });
  mkdirSync(join(from, "work", "app", "Firstmate 3000.app"), { recursive: true });
  writeFileSync(
    join(from, "work", "installed.json"),
    JSON.stringify({
      version: 1,
      app: join(from, "work", "app", "Firstmate 3000.app"),
      service: { label: "x", file: "/elsewhere/x.plist" },
    }),
  );
  // The work's bare clone of a project and a task's working copy of it, three levels down.
  const workClone = join(from, "work", "repos", "0123456789abcdef");
  git(from, "clone", "-q", "--bare", outside, workClone);
  git(workClone, "worktree", "add", "-q", "-b", "fm/task-three", join(from, WORK_COPY));
  writeFileSync(join(from, "update-channel.json"), '{"schemaVersion":1,"channel":"stable"}\n');
  recordStartAtLogin(from, true);

  // The database, its newest rows only in the log: built beside, copied in
  // while still open, as a quit that never folded its log leaves it. A
  // reader holds the empty file's view from before the first write, so no
  // checkpoint can fold any of the log into the main file, however many
  // pages the migrations write: SQLite folds the log by itself once it
  // passes a thousand pages, before a pragma set after them could stop it.
  const build = join(base, "build");
  mkdirSync(build);
  const firstView = new Database(join(build, "firstmate.db"));
  firstView.pragma("journal_mode = WAL");
  firstView.exec("BEGIN");
  firstView.prepare("SELECT count(*) FROM sqlite_master").get();
  const db = openDatabase(build);
  seedProject(db, { id: "r-inside", name: "inside", path: inFleet, setupKind: "init", addedAt: 1 });
  const tasks = new TaskService({ db });
  seedTask(tasks, {
    id: "one",
    title: "One",
    repoId: "r-inside",
    repoDir: inFleet,
    worktreeDir: join(from, "worktrees", "one"),
    sessionFile: join(from, "crewmates", "one", "sessions", "pi.jsonl"),
    status: "idle",
  });
  seedTask(tasks, {
    id: "two",
    title: "Two",
    repoDir: outside,
    worktreeDir: join(from, "worktrees", "two"),
    status: "idle",
  });
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    "firstmate-session-file",
    JSON.stringify(join(from, "firstmate", "sessions", "rolling.jsonl")),
  );
  for (const name of readdirSync(build)) copyFileSync(join(build, name), join(from, name));
  firstView.close();
  db.close();

  for (const { copy, file } of CLAUDE_SESSIONS) {
    const session = join(claude, "projects", encodeClaudeProjectDir(join(from, copy)));
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, file), '{"cwd":"x"}\n');
  }

  return {
    base,
    appData,
    from,
    to,
    outside,
    claude,
    move: { from, to },
    deps: { platform: process.platform, claudeConfigDir: claude, hostname: hostname() },
  };
}

function rows(dir: string, sql: string): unknown[] {
  const db = new Database(join(dir, "firstmate.db"), { readonly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

describe("the one-time move of a data folder", () => {
  it("never wakes for Firstmate 3000's own folders", () => {
    const world = olderFolder();
    expect(dueMove({ appData: world.appData, spelling: "fm", flavor: "release" })).toBeNull();
    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "dev" })).toBeNull();
    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "release" })).toEqual(
      world.move,
    );
  });

  it("brings the older folder's work over whole, and keeps the older folder as the recovery copy", async () => {
    const world = olderFolder();
    const { from, to } = world;
    // The work is only in the log the older app left: the main file alone has none of it.
    const mainOnly = join(scratchDir("fm-folder-move-main-"), "firstmate.db");
    copyFileSync(join(from, "firstmate.db"), mainOnly);
    const bare = new Database(mainOnly, { readonly: true });
    expect(
      bare.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'tasks'").get(),
    ).toEqual({
      n: 0,
    });
    bare.close();
    // An installer already wrote the new app's channel marker, and nothing else.
    mkdirSync(to);
    writeFileSync(join(to, "update-channel.json"), '{"schemaVersion":1,"channel":"alpha"}\n');

    const phases: string[] = [];
    const outcome = await runMove(world.move, {
      ...world.deps,
      progress: (progress) => {
        if (phases.at(-1) !== progress.phase) phases.push(progress.phase);
      },
    });

    expect(outcome).toEqual({ kind: "moved", startAtLogin: true });
    expect(phases).toEqual(["checking", "copying", "verifying", "finishing"]);
    expect(
      rows(
        to,
        `SELECT t.id, t.repo_dir, t.worktree_dir, x.session_file
         FROM tasks t LEFT JOIN task_execution x ON x.task_id = t.id ORDER BY t.id`,
      ),
    ).toEqual([
      {
        id: "one",
        repo_dir: join(to, "fleet", "inside"),
        worktree_dir: join(to, "worktrees", "one"),
        session_file: join(to, "crewmates", "one", "sessions", "pi.jsonl"),
      },
      {
        id: "two",
        repo_dir: world.outside,
        worktree_dir: join(to, "worktrees", "two"),
        session_file: null,
      },
    ]);
    expect(rows(to, "SELECT path FROM repos")).toEqual([{ path: join(to, "fleet", "inside") }]);
    expect(rows(to, "SELECT value FROM settings WHERE key = 'firstmate-session-file'")).toEqual([
      { value: JSON.stringify(join(to, "firstmate", "sessions", "rolling.jsonl")) },
    ]);
    expect(git(join(to, "worktrees", "one"), "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      "fm/task-one",
    );
    expect(git(join(to, "fleet", "inside"), "worktree", "list")).toContain(
      join(to, "worktrees", "one"),
    );
    expect(git(world.outside, "worktree", "list")).toContain(join(to, "worktrees", "two"));
    expect(git(join(to, "worktrees", "two"), "status", "--porcelain")).toBe("");
    expect(
      readlinkSync(join(to, "crewmates", "one", "sessions", "project-skills", "skills", "tidy")),
    ).toBe(join(to, "worktrees", "one", ".claude", "skills", "tidy"));
    expect(readlinkSync(join(to, "fleet", "outside"))).toBe(world.outside);
    expect(JSON.parse(readFileSync(join(to, "work", "installed.json"), "utf8")).app).toBe(
      join(to, "work", "app", "Firstmate 3000.app"),
    );
    expect(statSync(join(to, "accounts")).mode & 0o777).toBe(0o700);
    expect(statSync(join(to, "accounts", "codex", "a1", "auth.json")).mode & 0o777).toBe(0o600);
    // The newer install's channel marker is the one kept.
    expect(readFileSync(join(to, "update-channel.json"), "utf8")).toContain('"alpha"');
    // Claude's sessions, under the new working copies' names, beside the old:
    // the home's own and the work's (INF-283).
    const projects = join(world.claude, "projects");
    for (const { copy, file } of CLAUDE_SESSIONS)
      for (const folder of [to, from])
        expect(
          existsSync(join(projects, encodeClaudeProjectDir(join(folder, copy)), file)),
          join(folder, copy),
        ).toBe(true);
    expect(isProfileRetired(from)).toBe(true);
    expect(rows(from, "SELECT worktree_dir FROM tasks WHERE id = 'one'")).toEqual([
      { worktree_dir: join(from, "worktrees", "one") },
    ]);
    expect(stagedFolders(to)).toEqual([]);
    expect(moveLockHeld(moveLockPathFor(from))).toBe(false);
    expect(readMoveRecord(to)).toMatchObject({ state: "done", from, to });
    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "release" })).toBeNull();
    expect(await runMove(world.move, world.deps)).toEqual({ kind: "nothing" });
  });

  // INF-15854: on Linux the app data folder of a run with no window and its work folder each keep
  // the key to a display of the app's own, which its next start makes again, and a start that
  // ended before removing its part file leaves the key under that name too. The move leaves both
  // behind as the app's own keys (docs/saved-data-compatibility.md, "The one-time move"), and
  // neither is saved work; a file of those names deeper in, or a name no start writes, is the
  // person's and comes over.
  const displayNames = [
    { name: "display.auth", key: true },
    { name: "display.auth.4242.part", key: true },
    { name: "display.auth.1.part", key: true },
    { name: "display.auth.part", key: false },
    { name: "display.auth.4242.part.old", key: false },
  ];
  const writeKey = (file: string) =>
    writeFileSync(file, xauthority(randomBytes(DISPLAY_KEY_BYTES)), { mode: 0o600 });

  it("leaves every display key and part file beside one behind, and brings those names over from deeper in", async () => {
    const world = olderFolder();
    const folders = [
      { at: "", keys: true },
      { at: "work", keys: true },
      { at: join("crewmates", "one"), keys: false },
    ];
    for (const { at } of folders)
      for (const { name } of displayNames) writeKey(join(world.from, at, name));
    // The app's own folder holds only a run's display key from before the move: no work to ask about.
    mkdirSync(world.to);
    writeKey(join(world.to, "display.auth"));
    writeKey(join(world.to, "display.auth.77.part"));

    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    for (const { at, keys } of folders)
      for (const { name, key } of displayNames)
        expect(existsSync(join(world.to, at, name)), join(at, name)).toBe(!(keys && key));
    expect(existsSync(join(world.to, "display.auth.77.part"))).toBe(false);
  });

  it("counts no display key or part file beside one as saved work", () => {
    for (const { name, key } of displayNames) {
      const dir = scratchDir("fm-folder-move-display-");
      writeKey(join(dir, name));
      expect(holdsSavedWork(dir), name).toBe(!key);
    }
  });

  // Each Claude account keeps its sessions in a folder of its own beside the
  // terminal's (docs/claude-client.md), and resumes them only under the
  // working folder's new name too.
  it("copies the sessions in each Claude account's own folder under the new names", async () => {
    const world = olderFolder();
    const own = join(world.base, ".claude-infinitary-one");
    const session = join(
      own,
      "projects",
      encodeClaudeProjectDir(join(world.from, "worktrees", "one")),
    );
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, "s-own.jsonl"), '{"cwd":"x"}\n');
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    expect(
      existsSync(
        join(
          own,
          "projects",
          encodeClaudeProjectDir(join(world.to, "worktrees", "one")),
          "s-own.jsonl",
        ),
      ),
    ).toBe(true);
    expect(existsSync(join(session, "s-own.jsonl"))).toBe(true);
  });

  it("rewrites paths stored by either name of the folder, where a link lies on the way", async () => {
    const world = olderFolder();
    // The app reaches its folder through a link; everything stored names the resolved path.
    const alias = join(realpathSync(scratchDir("fm-folder-move-alias-")), "home");
    symlinkSync(world.base, alias);
    const from = join(alias, "Application Support", "firstmate-3000");
    const to = join(alias, "Application Support", "infinitary");
    expect(await runMove({ from, to }, world.deps)).toMatchObject({ kind: "moved" });
    expect(rows(to, "SELECT worktree_dir FROM tasks ORDER BY id")).toEqual([
      { worktree_dir: join(to, "worktrees", "one") },
      { worktree_dir: join(to, "worktrees", "two") },
    ]);
    expect(readFileSync(join(to, "worktrees", "one", ".git"), "utf8")).toBe(
      `gitdir: ${join(to, "fleet", "inside", ".git", "worktrees", "one")}\n`,
    );
    expect(realpathSync(git(join(to, "worktrees", "one"), "rev-parse", "--git-common-dir"))).toBe(
      realpathSync(join(to, "fleet", "inside", ".git")),
    );
    expect(git(world.outside, "worktree", "list")).toContain(join(to, "worktrees", "two"));
    // Claude names a session's folder by the path its client started in: either name.
    const projects = join(world.claude, "projects");
    for (const name of [to, realpathSync(to)])
      expect(
        existsSync(
          join(projects, encodeClaudeProjectDir(join(name, "worktrees", "one")), "s-1.jsonl"),
        ),
      ).toBe(true);
  });

  it("asks when both folders hold work, and keeps or brings as the person chose", async () => {
    const kept = olderFolder();
    mkdirSync(join(kept.to, "crewmates"), { recursive: true });
    writeFileSync(join(kept.to, "firstmate.db"), "");
    expect(await runMove(kept.move, kept.deps)).toMatchObject({
      kind: "ask",
      from: { path: kept.from },
      to: { path: kept.to },
    });
    expect(await runMove(kept.move, kept.deps, "keep")).toEqual({ kind: "kept" });
    expect(isProfileRetired(kept.from)).toBe(false);
    expect(dueMove({ appData: kept.appData, spelling: "inf", flavor: "release" })).toBeNull();

    const brought = olderFolder();
    mkdirSync(join(brought.to, "crewmates", "mine"), { recursive: true });
    expect(await runMove(brought.move, brought.deps, "bring")).toMatchObject({ kind: "moved" });
    const record = readMoveRecord(brought.to);
    expect(record?.setAside).toBeDefined();
    expect(existsSync(join(record?.setAside ?? "", "crewmates", "mine"))).toBe(true);
    expect(existsSync(join(brought.to, "crewmates", "mine"))).toBe(false);
  });

  it("takes an interrupted copy away and leaves both folders as they were", async () => {
    const world = olderFolder();
    const interrupted = await runMove(world.move, {
      ...world.deps,
      copy: async (root, staged, options) => {
        await copyTree(root, staged, {
          ...options,
          done: () => {
            throw new Error("The computer went to sleep.");
          },
        });
      },
    });
    expect(interrupted).toEqual({
      kind: "refused",
      refusal: { reason: "failed", detail: "The computer went to sleep.", committed: false },
    });
    expect(stagedFolders(world.to)).toEqual([]);
    expect(existsSync(world.to)).toBe(false);
    expect(isProfileRetired(world.from)).toBe(false);
    expect(moveLockHeld(moveLockPathFor(world.from))).toBe(false);
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
  });

  it("builds in a folder of its own while an earlier attempt's copier still writes", async () => {
    const world = olderFolder();
    // A launch stopped hard left its staged folder, and its copier may still be writing there.
    const earlier = stagedFolderFor(world.to, process.ppid);
    mkdirSync(join(earlier, "fleet"), { recursive: true });
    writeFileSync(join(earlier, "fleet", "half.bin"), "half");
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    expect(existsSync(join(world.to, "fleet", "half.bin"))).toBe(false);
    expect(stagedFolders(world.to)).toEqual([]);
  });

  it("refuses a copy that does not match, before anything changes", async () => {
    const world = olderFolder();
    const outcome = await runMove(world.move, {
      ...world.deps,
      copy: async (root, staged, options) => {
        await copyTree(root, staged, options);
        writeFileSync(join(staged, "fleet", "inside", "README.md"), "jello\n");
      },
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { reason: "failed", committed: false },
    });
    expect(isProfileRetired(world.from)).toBe(false);
    expect(existsSync(world.to)).toBe(false);
  });

  // INF-967's accepted plan: a clone is checked by its size and time, so a
  // file the older app changed after its clone must still stop the move.
  it.runIf(process.platform === "darwin")(
    "refuses a cloned file that changed during the copy, before anything changes",
    async () => {
      const world = olderFolder();
      const units: [string, boolean][] = [];
      const outcome = await runMove(world.move, {
        ...world.deps,
        copy: async (root, staged, options) => {
          await copyTree(root, staged, {
            ...options,
            done: (unit, cloned) => {
              units.push([unit, cloned]);
              options.done?.(unit, cloned);
            },
          });
          // The same size, written after the clone was made.
          writeFileSync(join(root, "fleet", "inside", "README.md"), "jello\n");
        },
      });
      expect(units.length).toBeGreaterThan(0);
      expect(units.filter(([, cloned]) => !cloned)).toEqual([]);
      expect(outcome).toMatchObject({
        kind: "refused",
        refusal: { reason: "failed", committed: false },
      });
      expect(outcome.kind === "refused" && outcome.refusal).toMatchObject({
        detail: expect.stringContaining("a different time"),
      });
      expect(isProfileRetired(world.from)).toBe(false);
      expect(existsSync(world.to)).toBe(false);
    },
  );

  // INF-967's accepted plan: a file written byte by byte is the one copy that
  // can silently differ, so its bytes are checked even when its size and time agree.
  it("refuses a written file whose bytes differ though its size and time agree", async () => {
    const world = olderFolder();
    const outcome = await runMove(world.move, {
      ...world.deps,
      // Node's copy writes every file's bytes, as it does on every system but a Mac.
      platform: "linux",
      copy: async (root, staged, options) => {
        await copyTree(root, staged, options);
        const file = join(staged, "fleet", "inside", "README.md");
        writeFileSync(file, "jello\n");
        const source = statSync(join(root, "fleet", "inside", "README.md"));
        utimesSync(file, source.atime, source.mtime);
      },
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { reason: "failed", committed: false },
    });
    expect(outcome.kind === "refused" && outcome.refusal).toMatchObject({
      detail: expect.stringContaining("different contents"),
    });
    expect(existsSync(world.to)).toBe(false);
  });

  // INF-967's accepted plan: the warm pool's spare working copies land one at
  // a time, so the bar moves as each one is copied.
  it("copies each spare working copy of the warm pool as a unit of its own", async () => {
    const world = olderFolder();
    const project = join(world.from, "worktree-pool", "0123abcd");
    const slots = ["1700000000000-a", "1700000000001-b"];
    for (const slot of slots) {
      mkdirSync(join(project, slot, "node_modules", "left-pad"), { recursive: true });
      writeFileSync(join(project, slot, "node_modules", "left-pad", "index.js"), slot);
    }
    chmodSync(project, 0o750);
    // A spare working copy's share of the bar: its own folder and every entry in it.
    const ownShares = new Map(
      slots.map((slot) => [
        join("worktree-pool", "0123abcd", slot),
        readdirSync(join(project, slot), { recursive: true }).length + 1,
      ]),
    );
    const copying: { done: number; total: number }[] = [];
    const units: string[] = [];
    const shares = new Map<string, number>();
    // The bar's rise inside one unit's own report is that unit's credit alone,
    // however many units the copy runs side by side: on a Mac the copier names
    // each entry as it goes, so a unit can be credited in full before another's
    // done is called, and the bar's reading at each done can repeat.
    const report = (unit: string, say: () => void) => {
      const before = copying.at(-1)?.done ?? 0;
      say();
      if (unit.startsWith("worktree-pool"))
        shares.set(unit, (shares.get(unit) ?? 0) + (copying.at(-1)?.done ?? 0) - before);
    };
    const items: MoveItem[] = [];
    const outcome = await runMove(world.move, {
      ...world.deps,
      progress: (progress) => {
        if (progress.phase === "copying") copying.push(progress);
        if (progress.item && progress.item !== items.at(-1)) items.push(progress.item);
      },
      copy: (root, staged, options) =>
        copyTree(root, staged, {
          ...options,
          copied: (unit, entries) => report(unit, () => options.copied?.(unit, entries)),
          done: (unit, cloned) => {
            units.push(unit);
            report(unit, () => options.done?.(unit, cloned));
          },
        }),
    });
    expect(outcome).toMatchObject({ kind: "moved" });
    expect(units.filter((unit) => unit.startsWith("worktree-pool")).sort()).toEqual([
      ...ownShares.keys(),
    ]);
    expect(shares).toEqual(ownShares);
    expect(copying.at(-1)?.done).toBe(copying.at(-1)?.total);
    // The window names each by its kind and its place among them, and a task's working copy by its short name.
    expect(items.filter((item) => item.kind === "spare-working-copy")).toEqual([
      { kind: "spare-working-copy", index: 1, of: 2, files: 1 },
      { kind: "spare-working-copy", index: 2, of: 2, files: 1 },
    ]);
    expect(items).toContainEqual(expect.objectContaining({ kind: "working-copy", name: "one" }));
    expect(
      readFileSync(
        join(
          world.to,
          "worktree-pool",
          "0123abcd",
          "1700000000001-b",
          "node_modules",
          "left-pad",
          "index.js",
        ),
        "utf8",
      ),
    ).toBe("1700000000001-b");
    expect(statSync(join(world.to, "worktree-pool", "0123abcd")).mode & 0o7777).toBe(0o750);
  });

  // INF-967's accepted plan: "Quit, continue later" while the move counts, copies or checks
  // leaves nothing changed, and the next launch starts the move again.
  it("stops when asked before its copy is checked, puts the app's own work back, and moves on the next launch", async () => {
    const world = olderFolder();
    mkdirSync(join(world.to, "crewmates", "mine"), { recursive: true });
    for (const phase of ["checking", "copying", "verifying"] as const) {
      const stop = new AbortController();
      const outcome = await runMove(
        world.move,
        {
          ...world.deps,
          signal: stop.signal,
          progress: (progress) => {
            if (progress.phase === phase && progress.done > 0)
              stop.abort(new Error("The move was stopped to continue later."));
          },
        },
        "bring",
      );
      expect(outcome).toEqual({
        kind: "refused",
        refusal: {
          reason: "failed",
          detail: "The move was stopped to continue later.",
          committed: false,
        },
      });
      expect(stagedFolders(world.to)).toEqual([]);
      expect(readdirSync(dirname(world.to)).sort()).toEqual(["firstmate-3000", "infinitary"]);
      expect(existsSync(join(world.to, "crewmates", "mine"))).toBe(true);
      expect(isProfileRetired(world.from)).toBe(false);
      expect(moveLockHeld(moveLockPathFor(world.from))).toBe(false);
    }
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "ask" });
    expect(await runMove(world.move, world.deps, "bring")).toMatchObject({ kind: "moved" });
  });

  // INF-3307 audit: "A folder move killed mid-copy loses the only pointer to the saved work".
  // A launch that brings the older work sets this app's own work aside before it copies,
  // and only the checked copy's record names where it went; a launch killed mid-copy
  // leaves that folder named by nothing. The next launch puts it back and asks again.
  /** Brings the older work under a launch killed mid-copy, leaving the disk as it stopped. */
  async function killedMidCopy(world: ReturnType<typeof olderFolder>): Promise<void> {
    mkdirSync(join(world.to, "crewmates", "mine"), { recursive: true });
    writeFileSync(join(world.to, "crewmates", "mine", "notes.md"), "my own work\n");
    // The killed launch: a process that is gone now, its locks left behind.
    const gone = spawnSync("true").pid;
    expect(processAlive(gone)).toBe(false);
    let reached: () => void = () => {};
    const copying = new Promise<void>((resolve) => {
      reached = resolve;
    });
    void runMove(
      world.move,
      {
        ...world.deps,
        pid: gone,
        copy: async (_root, staged) => {
          mkdirSync(join(staged, "fleet"), { recursive: true });
          writeFileSync(join(staged, "fleet", "half.bin"), "half");
          reached();
          // Killed here: the copy never ends and nothing after it runs.
          await new Promise(() => {});
        },
      },
      "bring",
    );
    await copying;
    expect(existsSync(world.to)).toBe(false);
  }

  it("puts the app's own work back after a launch killed mid-copy, and asks again", async () => {
    const world = olderFolder();
    await killedMidCopy(world);

    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "release" })).toEqual(
      world.move,
    );
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "ask" });
    expect(readFileSync(join(world.to, "crewmates", "mine", "notes.md"), "utf8")).toBe(
      "my own work\n",
    );
    expect(await runMove(world.move, world.deps, "bring")).toMatchObject({ kind: "moved" });
    const record = readMoveRecord(world.to);
    expect(
      readFileSync(join(record?.setAside ?? "", "crewmates", "mine", "notes.md"), "utf8"),
    ).toBe("my own work\n");
  });

  // INF-3307 review: a reinstall after the kill writes its channel marker into a fresh
  // folder; the work set aside still comes back, keeping the newer marker.
  it("puts the app's own work back past the channel marker a reinstall wrote after the kill", async () => {
    const world = olderFolder();
    await killedMidCopy(world);
    mkdirSync(world.to, { recursive: true });
    writeFileSync(join(world.to, "update-channel.json"), '{"schemaVersion":1,"channel":"alpha"}\n');

    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "ask" });
    expect(readFileSync(join(world.to, "crewmates", "mine", "notes.md"), "utf8")).toBe(
      "my own work\n",
    );
    expect(readFileSync(join(world.to, "update-channel.json"), "utf8")).toContain('"alpha"');
  });

  // The review of INF-5409: the profile a refused launch keeps for the copy that shows the person a
  // word, and its record, are the app's own helper state, never saved work: a fresh folder holding
  // them still takes the older work without a question, carries them as they are, and copies none
  // of the older folder's; and the work a killed launch set aside comes back past them.
  /** Puts a word's profile with a file in it, and its record, into `dir`. */
  function wordState(dir: string, profile: string, said: string): void {
    mkdirSync(join(dir, profile, "temp"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, profile, "kept"), said);
    writeFileSync(join(dir, "word-profile.json"), JSON.stringify({ profile }));
  }

  it("moves into a folder holding only a word's profile without asking, keeping that profile as it is", async () => {
    const world = olderFolder();
    wordState(world.from, "word-profile-Old123", "older");
    mkdirSync(world.to);
    wordState(world.to, "word-profile-New456", "newer");
    // Something of the person's in the older folder that is not word state comes over.
    writeFileSync(join(world.from, "notes.md"), "mine\n");

    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    expect(readMoveRecord(world.to)?.setAside).toBeUndefined();
    expect(readFileSync(join(world.to, "word-profile-New456", "kept"), "utf8")).toBe("newer");
    expect(JSON.parse(readFileSync(join(world.to, "word-profile.json"), "utf8"))).toEqual({
      profile: "word-profile-New456",
    });
    expect(existsSync(join(world.to, "word-profile-Old123"))).toBe(false);
    expect(readFileSync(join(world.to, "notes.md"), "utf8")).toBe("mine\n");
    // The older folder, the recovery copy, keeps its own as it was.
    expect(readFileSync(join(world.from, "word-profile-Old123", "kept"), "utf8")).toBe("older");
  });

  it("asks and sets the app's own work aside whole, word's profile and all, when it also holds work", async () => {
    const world = olderFolder();
    mkdirSync(join(world.to, "crewmates", "mine"), { recursive: true });
    wordState(world.to, "word-profile-New456", "newer");
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "ask" });
    expect(await runMove(world.move, world.deps, "bring")).toMatchObject({ kind: "moved" });
    const setAside = readMoveRecord(world.to)?.setAside ?? "";
    expect(readFileSync(join(setAside, "word-profile-New456", "kept"), "utf8")).toBe("newer");
    expect(existsSync(join(setAside, "word-profile.json"))).toBe(true);
    expect(existsSync(join(world.to, "word-profile-New456"))).toBe(false);
  });

  it("puts the app's own work back past a word's profile made after the kill, keeping both records", async () => {
    const world = olderFolder();
    // The work set aside already had a word's profile and its record.
    wordState(world.to, "word-profile-Set789", "set aside");
    await killedMidCopy(world);
    // A refused launch since made a new profile and record in the fresh folder.
    mkdirSync(world.to, { recursive: true });
    wordState(world.to, "word-profile-New456", "newer");

    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "ask" });
    expect(readFileSync(join(world.to, "crewmates", "mine", "notes.md"), "utf8")).toBe(
      "my own work\n",
    );
    expect(readFileSync(join(world.to, "word-profile-Set789", "kept"), "utf8")).toBe("set aside");
    expect(readFileSync(join(world.to, "word-profile-New456", "kept"), "utf8")).toBe("newer");
    // The work's own record stays the record; the newer one is kept beside it, never removed.
    expect(JSON.parse(readFileSync(join(world.to, "word-profile.json"), "utf8"))).toEqual({
      profile: "word-profile-Set789",
    });
    const carried = readdirSync(world.to).filter((name) =>
      name.startsWith("word-profile.json.carried-"),
    );
    expect(carried).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(world.to, carried[0] as string), "utf8"))).toEqual({
      profile: "word-profile-New456",
    });
  });

  it("resumes a move stopped after its copy was checked, without copying again", async () => {
    const world = olderFolder();
    // Made by a launch that then stopped: its own staged folder, named for it.
    expect(await stageMove(world.move, { ...world.deps, pid: process.ppid })).toBeNull();
    expect(readMoveRecord(stagedFolderFor(world.to, process.ppid))?.state).toBe("verified");
    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "release" })).toEqual(
      world.move,
    );
    const copy = vi.fn();
    expect(await runMove(world.move, { ...world.deps, copy })).toMatchObject({ kind: "moved" });
    expect(copy).not.toHaveBeenCalled();
    expect(stagedFolders(world.to)).toEqual([]);
    expect(git(world.outside, "worktree", "list")).toContain(join(world.to, "worktrees", "two"));
  });

  it("finishes a move stopped after its commit", async () => {
    const world = olderFolder();
    await runMove(world.move, world.deps);
    const record = readMoveRecord(world.to);
    if (!record) throw new Error("no record");
    // As a crash right after the rename leaves it: outside links not yet changed.
    for (const change of record.outside ?? []) writeFileSync(change.path, change.before);
    writeMoveRecord(world.to, { ...record, state: "committed" });
    expect(dueMove({ appData: world.appData, spelling: "inf", flavor: "release" })).toEqual(
      world.move,
    );
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    expect(git(world.outside, "worktree", "list")).toContain(join(world.to, "worktrees", "two"));
    expect(readMoveRecord(world.to)?.state).toBe("done");
  });

  it("refuses when the disk has too little room, and changes nothing", async () => {
    const world = olderFolder();
    const outcome = await runMove(world.move, {
      ...world.deps,
      free: () => 1000,
      clones: () => false,
    });
    expect(outcome).toMatchObject({ kind: "refused", refusal: { reason: "no-space", free: 1000 } });
    expect(stagedFolders(world.to)).toEqual([]);
    expect(isProfileRetired(world.from)).toBe(false);

    const full = await runMove(world.move, {
      ...world.deps,
      copy: async () => {
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      },
    });
    expect(full).toMatchObject({ kind: "refused", refusal: { reason: "no-space" } });
    expect(stagedFolders(world.to)).toEqual([]);
  });

  it("waits while the older app is open, another launch is moving, or the saved work is newer", async () => {
    const open = olderFolder();
    symlinkSync(`${hostname()}-${process.pid}`, join(open.from, "SingletonLock"));
    expect(await runMove(open.move, open.deps)).toEqual({
      kind: "refused",
      refusal: { reason: "old-app-open" },
    });

    const busy = olderFolder();
    expect(acquireMoveLock(moveLockPathFor(busy.from), process.ppid)).toBe(true);
    expect(await runMove(busy.move, busy.deps)).toEqual({
      kind: "refused",
      refusal: { reason: "busy" },
    });

    const newer = olderFolder();
    const db = new Database(join(newer.from, "firstmate.db"));
    db.prepare("INSERT INTO schema_migrations (version) VALUES (100000)").run();
    db.close();
    expect(await runMove(newer.move, newer.deps)).toEqual({
      kind: "refused",
      refusal: { reason: "unsupported" },
    });
    expect(lstatSync(newer.from).isDirectory()).toBe(true);
    expect(isProfileRetired(newer.from)).toBe(false);
  });

  // INF-19546 point 2, for outside issue #2897: older work that could not be checked is not newer work.
  it.runIf(process.getuid?.() !== 0)(
    "names the file it could not check, and moves nothing",
    async () => {
      const world = olderFolder();
      const record = join(world.from, "firstmate.db");
      chmodSync(record, 0o000);
      const result = await runMove(world.move, world.deps);
      chmodSync(record, 0o600);
      expect(result).toMatchObject({
        kind: "refused",
        refusal: { reason: "failed", detail: expect.stringContaining(record), committed: false },
      });
      expect(isProfileRetired(world.from)).toBe(false);
    },
  );

  /**
   * INF-5226: an app started from the copy kept inside its own folder (the
   * work's `work/app`) froze once Bring set that folder aside, since its
   * next page could not find the app's helper programs; the work's background
   * run, kept there too, would stop the same way. Bring refuses instead.
   */
  it("refuses to set its own folder aside while Infinitary runs from inside it, and changes nothing", async () => {
    const own = (world: World) => {
      mkdirSync(join(world.to, "crewmates", "mine"), { recursive: true });
      writeFileSync(join(world.to, "firstmate.db"), "");
    };
    const unchanged = (world: World) => {
      expect(existsSync(join(world.to, "crewmates", "mine"))).toBe(true);
      expect(readdirSync(world.appData).filter((name) => name.includes("set-aside"))).toEqual([]);
      expect(stagedFolders(world.to)).toEqual([]);
      expect(isProfileRetired(world.from)).toBe(false);
    };

    const inside = olderFolder();
    own(inside);
    const program = join(
      inside.to,
      "work",
      "app",
      "Infinitary.app",
      "Contents",
      "MacOS",
      "Infinitary",
    );
    mkdirSync(dirname(program), { recursive: true });
    writeFileSync(program, "");
    expect(await runMove(inside.move, { ...inside.deps, execPath: program }, "bring")).toEqual({
      kind: "refused",
      refusal: { reason: "app-runs-inside" },
    });
    unchanged(inside);

    const working = olderFolder();
    own(working);
    const release = lockFolder(join(working.to, "work"), { pid: process.ppid });
    try {
      expect(await runMove(working.move, working.deps, "bring")).toEqual({
        kind: "refused",
        refusal: { reason: "own-work-running" },
      });
    } finally {
      release();
    }
    unchanged(working);
    expect(await runMove(working.move, working.deps, "bring")).toMatchObject({ kind: "moved" });
  });

  /**
   * INF-295 (found in INF-276): a restart that stops Firstmate 3000's window
   * without a quit leaves its SingletonLock naming the window's process, and
   * after the restart that number may belong to any process, another user's
   * included. Every process a lock written before this computer last started
   * could name ended with that start, so the window is gone and the move goes on.
   */
  it("moves when Firstmate 3000's window lock was left before this computer last started", async () => {
    const world = olderFolder();
    const lock = join(world.from, "SingletonLock");
    const beforeStart = new Date(Date.now() - uptime() * 1000 - 15 * 60 * 1000);
    // The system's first process: running now, and never Firstmate 3000's window.
    expect(processAlive(1)).toBe(true);
    symlinkSync(`${hostname()}-1`, lock);
    lutimesSync(lock, beforeStart, beforeStart);
    expect(await runMove(world.move, world.deps)).toMatchObject({ kind: "moved" });
    expect(isProfileRetired(world.from)).toBe(true);
  });
});

// An installed app keeps its code in app.asar, which Electron's own file reads
// show as a folder; the move's check read it that way and stopped every later
// start of a Mac that runs work (INF-49), and its Node copier fails on it the
// same way. Run inside Electron, both hold the file as a file.
// An archive of one file and one link to it, as electron's asar packs them.
function asarWithLink(): Buffer {
  const json = Buffer.from(
    JSON.stringify({
      files: { "a.txt": { size: 2, offset: "0" }, "b.txt": { link: "a.txt" } },
    }),
  );
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(16 + padded);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + padded, 4);
  header.writeUInt32LE(4 + padded, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, Buffer.from("hi")]);
}

describe("the copy and its check inside Electron", () => {
  it("copy a folder holding an installed app's app.asar, and the check passes on the copy", async () => {
    const inElectron = await bundleForElectron("tests/helpers/folderMoveProcess.ts");
    const folder = scratchDir("infinitary-asar-from-");
    const staged = scratchDir("infinitary-asar-to-");
    const app = join(folder, "work/app/Infinitary.app/Contents/Resources");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "app.asar"), asarWithLink());
    const copied = inElectron("copy", folder, staged);
    expect(copied.status, copied.stderr).toBe(0);
    expect(
      readFileSync(join(staged, "work/app/Infinitary.app/Contents/Resources/app.asar")),
    ).toEqual(asarWithLink());
    const checked = inElectron("compare", folder, staged);
    expect(checked.status, checked.stderr).toBe(0);
  });
});
