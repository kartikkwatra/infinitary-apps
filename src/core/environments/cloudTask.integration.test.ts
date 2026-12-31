import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { englishOf } from "@shared/i18n/said";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apartExec } from "../../../tests/helpers/apartExec";
import { freePort, gitRouteHere } from "../../../tests/helpers/containersHere";
import { type GitHttpHost, startGitHttpHost } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CloudStandIn, KEY } from "../../../tests/worker-environments/cloudStandIn";
import { configureGitRoute } from "../hostEnv";
import { CloudConnectionStore } from "../storage/cloudConnectionStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { LeftoverPrograms } from "../tasks/leftoverPrograms";
import { readStops, taskStopsCommand } from "../tasks/taskStops";
import { git } from "../workspace/git";
import { configureInsideCopies } from "../workspace/insideCopy";
import { makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { cloudHosts } from "./cloudDriver";
import type { MachineHooks } from "./cloudMachines";
import { TaskEnvironments, TasksStay } from "./taskEnvironments";

/**
 * A task at a cloud provider from open to close (INF-18980's goal: "Destroy
 * and lease expiry are proven, so nothing keeps billing after a task closes",
 * and INF-18770's approved plan: the copy "lives inside the environment and
 * returns as a git commit"). The driver, the gate, the spending store and the
 * streams are the real ones, over E2B's published requests answered here
 * (`cloudStandIn.ts`), whose machine is a folder of its own on this computer.
 */

// Integration budget (docs/test-cohorts.md): real git over a real stream, some hundred processes a test.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TASK = "t1";
/** Two accounts at E2B, whose machines the stand-in keeps together. */
const ACCOUNTS = ["e2b", "e2b-2"];
const ME = ["-c", "user.name=Crew", "-c", "user.email=crew@example.test"];

let root: string;
let standIn: CloudStandIn;
let address: string;
let db: AppDatabase;
let spending: CloudSpendingStore;
let opened: TaskEnvironments[];
let hooks: MachineHooks;
/** The key the app holds. */
let key: string;
/** How often the provider has answered the driver. */
let answers: number;
/** Why the task may start nowhere now, as the account's own rules say. */
let barred: string | undefined;
/** The account a new task starts in. */
let first: string;
/** The one a new task starts in from the moment any account is asked. */
let next: string | undefined;
/** The accounts whose key was used, in turn. */
let asked: string[];
/** Holds how often the provider and its machines can still be reached, while a test counts that. */
let reach: string;
/** The app's git endpoint, for a task's key alone. */
let endpoint: GitHttpHost;

beforeEach(async () => {
  const scratch = realpathSync(scratchDir("cloud-task-"));
  root = join(scratch, "a folder");
  reach = join(root, "reach");
  // What a command still ending leaves goes with the test's own folder.
  vi.stubEnv("TMPDIR", scratch);
  opened = [];
  key = KEY;
  answers = 0;
  barred = undefined;
  first = "e2b";
  next = undefined;
  asked = [];
  mkdirSync(join(root, "scripts/drivers"), { recursive: true });
  symlinkSync(resolve("worker-environments/helpers"), join(root, "scripts/helpers"));
  endpoint = await startGitHttpHost((sent) => sent === `Basic ${btoa("infinitary:the-tasks-key")}`);
  endpoint.setRoot(join(root, "hosted"));
  const { port } = new URL(endpoint.origin);
  standIn = new CloudStandIn(machinesHere(port, String(await freePort())));
  address = await standIn.open(join(root, "ssh"));
  db = openInMemoryDatabase();
  spending = new CloudSpendingStore(db);
  const accounts = new CloudConnectionStore(db);
  for (const id of ACCOUNTS) accounts.add({ id, provider: "e2b", ref: id });
  writeFileSync(join(root, "key"), "the-tasks-key\n");
  gitRouteHere(Number(port), join(root, "key"));
});

afterEach(async () => {
  for (const one of opened) one.dispose();
  configureInsideCopies(undefined);
  configureGitRoute(undefined);
  await standIn.close();
  await endpoint.close();
  db.close();
  vi.unstubAllEnvs();
});

/**
 * The stand-in's container runtime, whose machines are folders here
 * (`apartExec`). The driver's words come through the stream and not on the
 * command line, so they are turned as they are read. A machine has a loopback
 * of its own, so the app's `port` is `inside` there, in an address or as a
 * whole word alone: a commit's name can hold the same digits.
 */
function machinesHere(port: string, inside: string): string {
  const outside = join(root, "tasks");
  const exec = join(root, "machine.sh");
  apartExec(exec, outside);
  const runtime = join(root, "runtime");
  // The bracket keeps apartExec from turning this name too.
  const turned = [
    `s#${outside.slice(0, -1)}[s]#${outside}#g`,
    `s#:${port}/#:${inside}/#g`,
    `s#${quoted(port)}#${quoted(inside)}#g`,
  ].join("; ");
  const read = `base64 -d | sed ${quoted(turned)})`;
  const lines = [
    "#!/bin/sh",
    '[ "$1" = exec ] || exit 0',
    `if [ -f ${quoted(reach)} ]; then left=$(cat ${quoted(reach)}); [ "$left" -gt 0 ] || exit 255; echo $((left - 1)) >${quoted(reach)}; fi`,
    "shift",
    '[ "$1" != -i ] || shift',
    "name=$1; shift; count=$#",
    "for word do",
    `  case $word in *'base64 -d)'*) word="\${word%%base64 -d)*}"${quoted(read)}"\${word#*base64 -d)}" ;; esac`,
    '  set -- "$@" "$word"',
    "done",
    'shift "$count"',
    `exec /bin/sh ${quoted(exec)} "$name" -- "$@"`,
    "",
  ];
  writeFileSync(runtime, lines.join("\n"), { mode: 0o755 });
  return runtime;
}
const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** The app's side, as it is after a start: what the last one knew of a machine it asks the provider for. */
function environments(): TaskEnvironments {
  for (const one of opened) one.dispose();
  const stateDir = join(root, "state");
  const made = new TaskEnvironments({
    stateDir,
    scriptsDir: join(root, "scripts"),
    owner: "this-app",
    folderOf: (taskId) => join(root, "tasks", taskId),
    runsInside: () => true,
    cloud: {
      connections: () => ACCOUNTS,
      name: () => "E2B",
      refusal: () => undefined,
      choose: () => {
        if (barred) throw new Error(barred);
        return first;
      },
      hosts: (connection, given) => {
        hooks = given;
        return cloudHosts({
          provider: "e2b",
          connection,
          stateDir,
          execScript: resolve("worker-environments/drivers/cloud/exec.sh"),
          owner: "this-app",
          withKey: async (call) => {
            asked.push(connection);
            if (existsSync(reach)) {
              const left = Number(readFileSync(reach, "utf8"));
              if (left <= 0) throw new Error("the provider cannot be reached");
              writeFileSync(reach, `${left - 1}\n`);
            }
            first = next ?? first;
            const answer = await call(key);
            answers++;
            return answer;
          },
          spending,
          refusal: () => barred,
          leaseMinutes: () => 15,
          hooks: given,
          address,
        });
      },
    },
  });
  opened.push(made);
  configureInsideCopies((taskId) => made.copyInside(taskId));
  return made;
}

async function project() {
  const repo = join(root, "website");
  mkdirSync(repo);
  await git(repo, ["init", "--quiet", "-b", "main"]);
  writeFileSync(join(repo, "page.html"), "<p>Before</p>\n");
  await git(repo, ["add", "-A"]);
  await git(repo, [...ME, "commit", "--quiet", "-m", "base"]);
  return taskOf(repo, TASK, "inf/task");
}

/** A task of the project at `repo`, with a clone of its own. */
async function taskOf(repo: string, taskId: string, branch: string) {
  await git(repo, ["branch", branch, "main"]);
  const folder = join(root, "tasks", taskId);
  const cwd = join(folder, "copy");
  const evidence = join(folder, "evidence");
  mkdirSync(evidence, { recursive: true });
  await makeTaskClone({ cwd, repoDir: repo, branch, taskId });
  const task = { taskId, runtime: "cloud" as const, cwd, folders: [evidence] };
  const commits = () => git(repo, ["log", "--format=%s", `main..${branch}`]);
  return { task, repo, cwd, evidence, commits };
}

/** The app's own record of the task's machine and of the account it is in. */
const record = () =>
  JSON.parse(readFileSync(join(root, "tasks", TASK, "environment.json"), "utf8")) as {
    id: string;
    connection: string;
  };

async function run(enter: string, command: string, cwd: string): Promise<string> {
  const child = spawn(enter, ["-c", `{ ${command}\n} 2>&1`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Crew",
      GIT_AUTHOR_EMAIL: "crew@example.test",
      GIT_COMMITTER_NAME: "Crew",
      GIT_COMMITTER_EMAIL: "crew@example.test",
    },
  });
  const ended = new Promise((done) => child.once("close", done));
  const out = await text(child.stdout);
  expect(await ended, out).toBe(0);
  return out;
}

/** What git inside gets from a code host, by the app's own route. */
async function fetched(enter: string, cwd: string): Promise<string> {
  const hosted = join(root, "hosted/forge/github.com/someone");
  if (!existsSync(hosted)) {
    mkdirSync(hosted, { recursive: true });
    await git(hosted, ["clone", "--quiet", "--bare", join(root, "website"), "website.git"]);
  }
  const from = "https://github.com/someone/website.git";
  return run(enter, `git fetch -q ${from} main && git log -1 --format=%s FETCH_HEAD`, cwd);
}

/** Its lease ends: the work comes home, and then the provider stops it. */
async function leaseEnds(): Promise<void> {
  await hooks.rest(record().id, () => true);
  const [machine] = standIn.machines.values();
  if (machine) {
    await standIn.stop(machine);
    machine.endsAt = Date.now();
  }
  standIn.calls.length = 0;
}
const machineStarts = () => standIn.calls.filter((call) => call.endsWith("/connect"));

describe.skipIf(process.platform === "win32")("a task at a cloud provider", () => {
  it("has its work home before its machine stops, and is read and closed then without starting it", async () => {
    const { task, cwd, evidence, commits } = await project();
    const { enter } = await environments().open(task);
    await run(
      enter,
      `echo '<p>After</p>' >page.html; git commit -qam inside; echo shot >'${evidence}/shot.png'`,
      cwd,
    );
    expect(readFileSync(join(cwd, "page.html"), "utf8")).toBe("<p>Before</p>\n");
    await leaseEnds();

    const next = environments();
    await next.open(task);
    await syncTaskClone(cwd);
    expect(await commits()).toBe("inside");
    expect(readFileSync(join(evidence, "shot.png"), "utf8")).toBe("shot\n");
    expect(machineStarts()).toEqual([]);

    await next.close(TASK);
    expect(machineStarts()).toEqual([]);
    expect(standIn.machines.size).toBe(0);
  });

  // INF-23026's approved design: "A project's code goes only to a connected provider that is not
  // paused and serves it by Use on. A yes the captain clicked must also name that provider."
  it("asks the provider for nothing while no account may take the task", async () => {
    const { task } = await project();
    barred = "not yet";
    await expect(environments().open(task)).rejects.toThrow("not yet");
    expect(standIn.calls).toEqual([]);
    barred = undefined;
    await environments().open(task);
    expect(standIn.machines.size).toBe(1);
  });

  // INF-23026's approved design: "A started task keeps its provider."
  it("stays in its account though another comes first since", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    await run(enter, "echo here >note.txt", cwd);
    const machines = [...standIn.machines.keys()];
    first = "e2b-2";
    const again = await environments().open(task);
    expect(await run(again.enter, "cat note.txt", cwd)).toBe("here\n");
    expect(record().connection).toBe("e2b");
    expect([...standIn.machines.keys()]).toEqual(machines);
  });

  // INF-23026's approved design: "If a provider fails while starting, never move to the next."
  it("does not start in the next account when the first one's provider fails", async () => {
    const { task } = await project();
    key = "a key the provider refuses";
    next = "e2b-2";
    await expect(environments().open(task)).rejects.toThrow();
    expect(new Set(asked)).toEqual(new Set(["e2b"]));
    expect(standIn.machines.size).toBe(0);
  });

  // INF-23026's approved design, Remove: "brings their work home, deletes the sandboxes, then forgets
  // the key"; its tasks go on in the next account.
  it("has its work home when the person removes its account, and goes on in another", async () => {
    const { task, cwd, commits } = await project();
    const app = environments();
    const { enter, inside } = await app.open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    const [before] = standIn.machines.keys();
    first = "e2b-2";
    await app.leave("e2b", [TASK], false);
    expect(await commits()).toBe("first");
    expect(standIn.machines.size).toBe(0);

    const log = await inside?.start(["git", "-C", cwd, "log", "-1", "--format=%s"]);
    expect(log && (await text(log.child.stdout as Readable))).toBe("first\n");
    expect([...standIn.machines.keys()]).not.toContain(before);
    expect(standIn.machines.size).toBe(1);
    expect(record().connection).toBe("e2b-2");
  });

  it("keeps the machine and its record when its work could not come home as the account was removed", async () => {
    const { task, cwd, commits } = await project();
    const app = environments();
    const { enter } = await app.open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    key = "a key the provider refuses";
    await expect(app.leave("e2b", [TASK], true)).rejects.toThrow(TasksStay);
    expect(standIn.machines.size).toBe(1);
    key = KEY;
    await app.close(TASK);
    expect(await commits()).toBe("first");
  });

  it("starts again with the crewmate's next command, whose work is brought home before the close destroys it", async () => {
    const { task, cwd, commits } = await project();
    const { enter } = await environments().open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    await leaseEnds();

    const next = environments();
    const again = await next.open(task);
    await run(again.enter, "git commit -q --allow-empty -m second", cwd);
    expect(machineStarts()).toHaveLength(1);
    await next.close(TASK);
    expect(await commits()).toBe("second\nfirst");
    expect(standIn.machines.size).toBe(0);
  });

  // Found in review: E2B freezes a machine with its programs, so git's relay from before still held its port.
  it("fetches with git after its machine woke with the old relay still running", async () => {
    const { task, cwd } = await project();
    const first = await environments().open(task);
    expect(await fetched(first.enter, cwd)).toBe("base\n");
    await leaseEnds();
    const { enter } = await environments().open(task);
    expect(await fetched(enter, cwd)).toBe("base\n");
    expect(machineStarts()).toHaveLength(1);
  });

  it("fetches with git again after its stream was cut with the old relay still running", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    const [machine] = standIn.machines.values();
    if (machine) standIn.cutStreams(machine);
    // The app starts the relay again after a moment, and until then a fetch fails.
    await expect
      .poll(() => fetched(enter, cwd).catch(() => "not yet"), { timeout: 20_000, interval: 500 })
      .toBe("base\n");
  });

  // Found in the app's trial at boat.dev, where a fetch sent just after a stop at the provider never ended.
  it("starts a machine its provider stopped early with the crewmate's next command, git's route with it", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    expect(await fetched(enter, cwd)).toBe("base\n");
    const [machine] = standIn.machines.values();
    // Asked about it any sooner, the app would find it running and renew its lease in time.
    if (machine) await standIn.stop(machine);
    answers = 0;
    // The relay's stream ends with the machine, and the app asks the provider why.
    await expect.poll(() => answers, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(await fetched(enter, cwd)).toBe("base\n");
    expect(machineStarts()).toHaveLength(1);
  });

  // Found in the app's trial at E2B: the way in named a socket that ended with the app that wrote it.
  it("runs a task's stop inside for a close after the app started again, and keeps what it wrote", async () => {
    const { task, cwd, evidence } = await project();
    await environments().open(task);
    const closing = await environments().closing(TASK);
    await run(closing?.enter as string, `echo stopped >'${evidence}/stop.txt'`, cwd);
    await closing?.close();
    expect(readFileSync(join(evidence, "stop.txt"), "utf8")).toBe("stopped\n");
    expect(standIn.machines.size).toBe(0);
  });

  it("is destroyed at the next start of the app, its work home first, when its close could not reach the provider", async () => {
    const { task, cwd, commits } = await project();
    const first = environments();
    const { enter } = await first.open(task);
    await run(enter, "git commit -q --allow-empty -m inside", cwd);
    key = "a key the provider refuses";
    await expect(first.close(TASK)).rejects.toThrow();
    expect(await environments().sweep(() => false)).toEqual(["cloud"]);
    expect(standIn.machines.size).toBe(1);
    key = KEY;
    expect(await environments().sweep(() => false)).toEqual([]);
    expect(await commits()).toBe("inside");
    expect(standIn.machines.size).toBe(0);
  });
});

/**
 * A task that leaves its sandbox for the first mate's computer. The goal's
 * checks "by machine across cases": "the commits and files after the move are
 * the ones the sandbox held; the sandbox is deleted only after they arrived."
 */
describe.skipIf(process.platform === "win32")("a task that leaves its cloud sandbox", () => {
  /** Work a crewmate may leave behind at a pause, each a command that makes it. */
  const KINDS: Record<string, (evidence: string) => string> = {
    // Before the rest, since a stash and a checkout take what is not committed yet.
    stash: () =>
      "echo '<p>Older</p>' >page.html; git stash -q; echo '<p>Saved</p>' >page.html; git stash -q",
    branch: () =>
      "git checkout -q -b other; echo '<p>Other</p>' >other.html; git add other.html; git commit -qm other; git checkout -q -",
    commit: () => "echo '<p>Committed</p>' >about.html; git add about.html; git commit -qm about",
    edit: () => "echo '<p>Edited</p>' >page.html",
    staged: () => "echo '<p>Staged</p>' >staged.html; git add staged.html",
    new: () =>
      "mkdir -p 'new folder'; printf 'a\\000b' >'new folder/a b.bin'; chmod +x 'new folder/a b.bin'; ln -s 'a b.bin' 'new folder/link'",
    deleted: () => "git rm -q --cached old.html; rm old.html",
    evidence: (evidence) => `echo shot >'${evidence}/shot.png'`,
  };
  /** Every file git does not ignore, whole, with the commits, branches, saved work, index and the task's evidence. */
  const held = (evidence: string) =>
    [
      "git log --format='%H %s'",
      "git symbolic-ref HEAD; git for-each-ref refs/heads",
      "git stash list --format=%H",
      "git status --porcelain=v1 -uall",
      "git ls-files -s",
      `for path in $(git ls-files -co --exclude-standard | tr ' ' '?') '${evidence}'/*; do`,
      '  [ -e "$path" ] || continue',
      '  if [ -L "$path" ]; then echo "link $path $(readlink "$path")"',
      '  else [ -x "$path" ] && printf "runs "; echo "$path $(git hash-object --no-filters "$path")"; fi',
      "done",
    ].join("\n");
  const here = (cwd: string, evidence: string) => run("/bin/sh", held(evidence), cwd);

  async function sandbox() {
    const made = await project();
    const app = environments();
    return { ...(await inSandbox(app, made)), app };
  }

  async function inSandbox(app: TaskEnvironments, made: Awaited<ReturnType<typeof taskOf>>) {
    const { enter } = await app.open(made.task);
    await run(enter, "echo old >old.html; git add old.html; git commit -qm old", made.cwd);
    return { ...made, enter };
  }

  it("brings home exactly what the sandbox holds, for every combination of the work it can hold", async () => {
    const { app, ...first } = await sandbox();
    const lanes = [first];
    for (const lane of ["t2", "t3", "t4"])
      lanes.push(await inSandbox(app, await taskOf(first.repo, lane, `inf/${lane}`)));
    const kinds = Object.entries(KINDS);
    let tried = 0;
    // Each sandbox takes its share, all at once, since one alone takes minutes.
    const ends = lanes.map(async ({ task, cwd, evidence, enter }, lane) => {
      const base = (await run(enter, "git rev-parse HEAD", cwd)).trim();
      for (let set = lane; set < 2 ** kinds.length; set += lanes.length) {
        const chosen = kinds.filter((_, at) => set & (1 << at));
        const make = chosen.map(([, command]) => `${command(evidence)}\n`).join("");
        // From nothing each time, so what an earlier combination brought here must go again.
        const inside = await run(
          enter,
          `git reset -q --hard ${base}; git clean -qfd; git stash clear; git branch -q -D other 2>/dev/null; rm -f '${evidence}'/*\n${make}${held(evidence)}`,
          cwd,
        );
        await app.bringHome(task.taskId);
        const name = chosen.map(([kind]) => kind).join(" and ") || "nothing";
        expect(await here(cwd, evidence), name).toBe(inside);
        tried++;
      }
    });
    const failed = (await Promise.allSettled(ends)).find((end) => end.status === "rejected");
    if (failed) throw failed.reason;
    expect(tried).toBe(256);
  }, 240_000);

  it.each([
    ["goes on", false],
    ["starts again", true],
  ])(
    "has the work here or in the sandbox wherever the move is cut off, and ends with it here once the app %s",
    async (_name, restarts) => {
      const { task, cwd, evidence, app: first } = await sandbox();
      let app = first;
      let cut = true;
      let at = 0;
      for (; cut; at++) {
        const { enter } = await app.open(task);
        const work = `echo ${at} >page.html; echo ${at} >staged.html; git add staged.html; echo ${at} >'${evidence}/shot.png'`;
        const saved = `echo 'saved ${at}' >page.html; git stash -q; git branch 'other-${at}'`;
        const make = `${saved}\n${work}; git commit -q --allow-empty -m 'step ${at}'\necho after >>page.html`;
        const inside = await run(enter, `${make}\n${held(evidence)}`, cwd);
        /** What was here each time the app took the work to be home, just before the sandbox was left. */
        const home: string[] = [];
        const move = async () => {
          if (existsSync(join(root, "tasks", TASK, "environment.json"))) {
            await app.bringHome(TASK);
            home.push(await here(cwd, evidence));
            await app.leaveCloud(TASK);
          }
          await app.deleteLeft(TASK);
        };
        writeFileSync(reach, `${at}\n`);
        cut = await move().then(
          () => false,
          () => true,
        );
        // Whatever was cut off, one of the two sides has all of it.
        if (standIn.machines.size === 0)
          expect(await here(cwd, evidence), `deleted after ${at}`).toBe(inside);
        rmSync(reach);
        if (restarts) app = environments();
        await move();
        expect(new Set(home), `home after ${at}`).toEqual(new Set([inside]));
        expect(standIn.machines.size, `machines after ${at}`).toBe(0);
        expect(await here(cwd, evidence), `ended after ${at}`).toBe(inside);
      }
      expect(at).toBeGreaterThan(4);
    },
    240_000,
  );

  it.each(["is left", "is deleted"])(
    "ends with the work here and no sandbox when the app quits before the sandbox %s",
    async (before) => {
      const { cwd, evidence, app, enter } = await sandbox();
      const inside = await run(enter, `echo own >page.html\n${held(evidence)}`, cwd);
      await app.bringHome(TASK);
      if (before === "is deleted") await app.leaveCloud(TASK);
      const next = environments();
      // What a launch does for a record that says the task runs here.
      await next.leaveCloud(TASK);
      await next.deleteLeft(TASK);
      expect(standIn.machines.size).toBe(0);
      expect(await here(cwd, evidence)).toBe(inside);
    },
  );

  // A stop's own words: what it stops is where it was registered (`docs/leftover-programs.md`).
  it("runs the task's registered stops in the sandbox it left, before that is deleted, and none here", async () => {
    const { cwd, app, enter } = await sandbox();
    const own = join(cwd, ".git/only-inside");
    await run(enter, `echo inside >'${own}'`, cwd);
    const tasksDir = join(root, "tasks");
    const ran = join(root, "ran");
    const stops = (inside: boolean) =>
      taskStopsCommand(join(tasksDir, TASK), Date.now, undefined, undefined, inside);
    stops(true).add({ label: "server", command: `cat '${own}' >>'${ran}'` });
    stops(false).add({ label: "machine", command: `echo here >>'${ran}'` });
    const notes: string[] = [];
    const leftovers = new LeftoverPrograms({
      crewmatesDir: tasksDir,
      environments: app,
      tasks: {
        get: () => undefined,
        note: (_id, line) => notes.push(typeof line === "string" ? line : englishOf(line)),
        graph: { carrierOf: () => undefined, escalatedTo: () => [] },
      },
    });
    await app.bringHome(TASK);
    await app.leaveCloud(TASK);
    await leftovers.stopInLeft(TASK);
    expect(readFileSync(ran, "utf8")).toBe("inside\n");
    expect(notes).toEqual(['Leftovers at close: stop "server" ran.']);
    expect(standIn.machines.size).toBe(1);
    await app.deleteLeft(TASK);
    await leftovers.stopInLeft(TASK);
    expect(notes).toHaveLength(1);
    expect(readStops(join(tasksDir, TASK)).stops.map(({ label }) => label)).toEqual(["machine"]);
  });

  const LIBRARY = "vendor/a library";
  /** A sandbox whose working copy has the submodule `LIBRARY`, which lives in a folder here. */
  async function withLibrary() {
    const made = await sandbox();
    const library = join(root, "library");
    mkdirSync(library);
    await git(library, ["init", "--quiet", "-b", "main"]);
    await git(library, [...ME, "commit", "--quiet", "--allow-empty", "-m", "units"]);
    // Git fetches a submodule from a folder only when told that it may.
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    const inner = (command: string) => run(made.enter, `cd '${LIBRARY}'; ${command}`, made.cwd);
    await run(
      made.enter,
      `git -c protocol.file.allow=always submodule add -q '${library}' '${LIBRARY}' && git commit -qm library`,
      made.cwd,
    );
    return { ...made, library, inner };
  }

  // Found in review: a repository inside the copy comes as its commit alone, so it went with the sandbox.
  it("stays in the sandbox while it holds work no reading carries, and names it", async () => {
    const { cwd, evidence, app, enter, inner } = await withLibrary();
    const nested = (at: string) => `mkdir -p '${at}'; git -C '${at}' init -q`;
    const changed = `its working copy has changes inside its submodule ${LIBRARY}, which`;
    const own = `its submodule ${LIBRARY} holds commits only the sandbox has`;
    const here = (command: string) => run(enter, command, cwd);
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      [
        "holds tools/a kit, a repository of its own",
        () => here(nested("tools/a kit")),
        () => here("rm -rf tools"),
      ],
      [
        "holds kit, a repository of its own",
        () => here(`${nested("kit")}; echo file >kit/tracked; git update-index --add kit/tracked`),
        () => here("git rm -qf --cached kit/tracked; rm -rf kit"),
      ],
      [
        "holds tree, a repository of its own",
        () => here("git worktree add -q tree -b tree"),
        () => here("git worktree remove --force tree"),
      ],
      [changed, () => inner("echo new >draft"), () => inner("rm draft")],
      [
        own,
        () => inner("git commit -q --allow-empty -m own; git -C ../.. commit -qam bump"),
        () => here(`git reset -q --hard HEAD~; git -C '${LIBRARY}' reset -q --hard HEAD~`),
      ],
      [
        own,
        () => inner("echo saved >draft; git add draft; git stash -q"),
        () => inner("git stash clear"),
      ],
      [
        own,
        () =>
          inner("git checkout -q -b own; git commit -q --allow-empty -m own; git checkout -q -"),
        () => inner("git branch -q -D own"),
      ],
      [
        `${evidence}/latest.png, which is no plain file`,
        () => here(`ln -s shot.png '${evidence}/latest.png'`),
        () => here(`rm '${evidence}/latest.png'`),
      ],
      [
        `${evidence}/.git, which is no plain file, or is in a git folder`,
        () => here(`git -C '${evidence}' init -q`),
        () => here(`rm -rf '${evidence}/.git'`),
      ],
      [
        `${evidence}/two, which is no plain file, or is in a git folder, or has a name on two lines`,
        () => here(`echo shot >'${evidence}/two\nlines'`),
        () => here(`rm '${evidence}/two\nlines'`),
      ],
    ];
    for (const [why, make, drop] of cases) {
      await make();
      await expect(app.bringHome(TASK), why).rejects.toThrow(why);
      expect(standIn.machines.size).toBe(1);
      await drop();
      await app.bringHome(TASK);
    }
  });

  // The approved plan: a sandbox stays only if the files and commits cannot arrive. Found in review: a
  // stopped one had to start to be left, which a paused account or a used-up limit refuses.
  it("leaves a sandbox that stopped with its work home without starting it, whatever its account allows", async () => {
    const { cwd, evidence, app, enter } = await withLibrary();
    const inside = await run(enter, `echo own >page.html\n${held(evidence)}`, cwd);
    await leaseEnds();
    barred = "the account is paused";
    // A file no reading brought is only in the sandbox.
    await expect(app.bringHome(TASK, ["out"])).rejects.toThrow("the account is paused");
    await app.bringHome(TASK);
    expect(await here(cwd, evidence)).toBe(inside);
    expect(existsSync(join(cwd, LIBRARY, ".git"))).toBe(true);
    await app.leaveCloud(TASK);
    await app.deleteLeft(TASK);
    expect(machineStarts()).toEqual([]);
    expect(standIn.machines.size).toBe(0);
  });

  it("names the repository a stopped sandbox holds without starting it, and asks again once a command ran", async () => {
    const { task, cwd, enter } = await sandbox();
    await run(enter, "mkdir kit; git -C kit init -q", cwd);
    await leaseEnds();
    barred = "the account is paused";
    const next = environments();
    await expect(next.bringHome(TASK)).rejects.toThrow("holds kit, a repository of its own");
    expect(machineStarts()).toEqual([]);
    barred = undefined;
    const again = await next.open(task);
    await run(again.enter, "rm -rf kit", cwd);
    await next.bringHome(TASK);
  });

  it("asks a stopped sandbox itself when it did not answer before it stopped", async () => {
    const { cwd, app, enter } = await sandbox();
    await run(enter, "mkdir kit; git -C kit init -q", cwd);
    await leaseEnds();
    // As a version before the question noted it, and one whose question was cut off.
    const file = join(root, "tasks", TASK, "environment.json");
    writeFileSync(file, JSON.stringify({ ...record(), home: true }));
    await expect(app.bringHome(TASK)).rejects.toThrow("holds kit, a repository of its own");
    expect(machineStarts()).toHaveLength(1);
  });

  it("has a clean submodule here again, and leaves a repository git ignores", async () => {
    const { cwd, app, enter, library } = await withLibrary();
    writeFileSync(join(library, "units.txt"), "kWh\n");
    await git(library, ["add", "-A"]);
    await git(library, [...ME, "commit", "--quiet", "-m", "more units"]);
    await run(
      enter,
      `cd '${LIBRARY}'; git -c protocol.file.allow=always pull -q; cd ../..; echo cache/ >.gitignore; git add -A; git commit -qm units; git init -q cache/kit; git init -q cache/kit/part`,
      cwd,
    );
    await app.bringHome(TASK);
    expect(readFileSync(join(cwd, LIBRARY, "units.txt"), "utf8")).toBe("kWh\n");
    expect(await run("/bin/sh", "git status --porcelain; git submodule status", cwd)).toBe(
      await run(enter, "git status --porcelain; git submodule status", cwd),
    );
  });

  it("stays in the sandbox, with nothing of any submodule here, when one cannot be fetched here", async () => {
    const { cwd, app, enter, library } = await withLibrary();
    const second = `${library} two`;
    await git(root, ["clone", "--quiet", library, second]);
    await run(
      enter,
      `git -c protocol.file.allow=always submodule add -q '${second}' vendor/two && git commit -qm two`,
      cwd,
    );
    renameSync(second, `${second} away`);
    await expect(app.bringHome(TASK)).rejects.toThrow(
      "A submodule of the moved work could not be checked out here",
    );
    const there = () => [LIBRARY, "vendor/two"].filter((at) => existsSync(join(cwd, at, ".git")));
    expect(there()).toEqual([]);
    renameSync(`${second} away`, second);
    await app.bringHome(TASK);
    expect(there()).toEqual([LIBRARY, "vendor/two"]);
  });

  // The move's own ask: "keep" names the files git ignores that come too (`docs/helper/off-a-cloud-sandbox.md`).
  it("brings the ignored files the move names, and stays for one it cannot bring", async () => {
    const { cwd, app, enter } = await sandbox();
    await run(
      enter,
      [
        "echo 'out/' >.gitignore; mkdir -p 'out/a folder' out/left",
        "printf 'a\\000b' >'out/a folder/plain.bin'; echo run >'out/a folder/run.sh'; chmod +x 'out/a folder/run.sh'",
        "ln -s plain.bin 'out/a folder/link'; echo left >out/left/file; git init -q out/kit",
      ].join("\n"),
      cwd,
    );
    for (const [path, why] of [
      ["out/none", "out/none, named to move with it, is not in its working copy"],
      ["../evidence", "../evidence, named to move with it, is not inside its working copy"],
      ["out/kit", "named to move with it, could not be brought"],
    ] as const)
      await expect(app.bringHome(TASK, [path]), path).rejects.toThrow(why);
    await app.bringHome(TASK, ["out/a folder"]);
    expect(readdirSync(join(cwd, "out"))).toEqual(["a folder"]);
    expect(readdirSync(join(cwd, "out/a folder")).sort()).toEqual(["link", "plain.bin", "run.sh"]);
    expect(readFileSync(join(cwd, "out/a folder/plain.bin"), "utf8")).toBe("a\0b");
    expect(statSync(join(cwd, "out/a folder/run.sh")).mode & 0o100).toBe(0o100);
    expect(readlinkSync(join(cwd, "out/a folder/link"))).toBe("plain.bin");
  });

  it("stays in the sandbox while a merge or a rebase is under way there", async () => {
    const { cwd, evidence, app, enter } = await sandbox();
    await run(
      enter,
      "git checkout -qb side; echo side >page.html; git commit -qam side; git checkout -q -; echo ours >page.html; git commit -qam ours",
      cwd,
    );
    for (const [start, stop] of [
      ["git merge -q side", "git merge --abort"],
      ["git merge -q -s ours --no-commit side", "git merge --abort"],
      ["git rebase -q side", "git rebase --abort"],
      ["git cherry-pick side", "git cherry-pick --abort"],
    ] as const) {
      await run(enter, `${start} || true`, cwd);
      await expect(app.bringHome(TASK), start).rejects.toThrow(
        "its working copy is in the middle of a merge, rebase or similar",
      );
      const inside = await run(enter, `${stop}\n${held(evidence)}`, cwd);
      await app.bringHome(TASK);
      expect(await here(cwd, evidence), stop).toBe(inside);
    }
  });

  it("says so when the sandbox is gone with work in it", async () => {
    const { task, cwd, app, enter } = await sandbox();
    await run(enter, "echo lost >page.html", cwd);
    standIn.machines.clear();
    await expect(app.bringHome(TASK)).rejects.toThrow("its cloud sandbox is gone");
    // Its next turn works from what is here, and that one can leave.
    await app.open(task);
    await app.bringHome(TASK);
    await app.leaveCloud(TASK);
    await app.deleteLeft(TASK);
    expect(standIn.machines.size).toBe(0);
  });
});
