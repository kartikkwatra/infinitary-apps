import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel } from "../axi/channel";
import type { WorkflowRun } from "../forge/workflows";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { type GithubRepo, GithubRuns } from "./githubRuns";
import { LoadLine } from "./loadLine";

vi.setConfig({ testTimeout: 30_000 });

// INA-44, INA-40's approved plan: a listed test run still waiting in this computer's line
// after 2 minutes goes to GitHub when the decision model says so. The run keeps its place
// until GitHub's machine starts; its log, result files and exit code come back to the
// command that waited; a GitHub failure returns it to its place; a cancel or the line
// freeing first cancels GitHub's; no tmp/run- branch is left; 1,500 minutes a month.
// Fixture: the real native wrapper, task channel, command process, line and git pushes to
// a bare origin; the recorded busy Mac reading (loadLine.integration.test.ts) for
// capacity. GitHub's API and the decision model are stand-ins.
// Failure: a run that starts twice, loses its output or exit status, reads a broken GitHub
// run as a test result, keeps its GitHub run or branch after it is not needed, or spends
// minutes past the allowance.
// INA-50, INA-49's review: a run GitHub took returns to its place when its result cannot be
// read, GitHub stays down or GitHub overruns the job's limit; a run cancelled before GitHub
// lists it is still cancelled; a new file that keeps a run here is named to its command.

const busy: ResourceObservation = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 250,
  cpu: { logicalCpus: 10, idleFraction: 0 },
  memory: {
    totalBytes: 25_165_824 * 1024,
    freeBytes: 356_672 * 1024,
    purgeableBytes: 335_184 * 1024,
    fileBackedBytes: 6_852_624 * 1024,
  },
};
const bin = resolve(__dirname, "../../../resources/axi-bin");
const launcher = join(bin, "infinitary-load-axi");
const TASK = "INA-44";
const START = Date.UTC(2027, 0, 5, 9);
const WORKFLOW = `name: Listed tests
on:
  workflow_dispatch:
    inputs:
      test:
        required: true
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - run: jq .runs .infinitary/github-runs.json
`;

let entry: string;
const stops: (() => unknown)[] = [];
beforeAll(async () => {
  entry = await bundleAxiProcess();
}, 60_000);
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    env: hostEnv({}),
    encoding: "utf8",
  }).trim();
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, { mode: path.endsWith(".sh") ? 0o755 : 0o644 });
  }
}

async function setup(options: { github?: boolean; spentMinutes?: number } = {}) {
  const dir = scratchDir("infinitary-github-runs-");
  const origin = join(dir, "origin.git");
  const top = join(dir, "work");
  mkdirSync(origin);
  mkdirSync(top);
  sh(origin, "init", "--quiet", "--bare", "--initial-branch=main");
  sh(top, "init", "--quiet", "--initial-branch=main");
  write(top, {
    ".infinitary/github-runs.json": JSON.stringify({
      version: 1,
      runs: [{ name: "unit", argv: ["scripts/test.sh", "unit"] }],
    }),
    ".github/workflows/tests.yml": WORKFLOW,
    "scripts/test.sh": '#!/bin/sh\necho "ran here"\n',
  });
  sh(top, "add", "-A");
  sh(top, "commit", "--quiet", "-m", "base");
  sh(top, "remote", "add", "origin", origin);
  sh(top, "push", "--quiet", "origin", "main");
  const clock = { wall: START };
  const line = new LoadLine({
    stateFile: join(dir, "load", "holds.json"),
    now: () => 0,
    wallClock: () => clock.wall,
    // A kept claim ends here rather than at the app's 30 seconds.
    claimHoldMs: 1_000,
  });
  stops.push(() => line.dispose());
  line.observe(busy, null);

  const github = {
    dispatched: [] as { ref: string; inputs?: Record<string, string> }[],
    cancelled: [] as number[],
    status: "queued" as "queued" | "in_progress" | "completed",
    artifact: undefined as Buffer | undefined,
    private: true,
    listed: true,
    /** The read that fails, as one of GitHub's requests would. */
    broken: undefined as "run" | "download" | undefined,
  };
  const reach = (read: "run" | "download") => {
    if (github.broken === read) throw new Error("GitHub did not finish answering");
  };
  const run = () => ({ id: 7, status: github.status }) as unknown as WorkflowRun;
  const repo: GithubRepo = {
    fullName: "owner/app",
    repoId: "r1",
    forge: {
      workflows: {
        dispatch: async (_file: string, ref: string, inputs?: Record<string, string>) => {
          github.dispatched.push({ ref, ...(inputs ? { inputs } : {}) });
        },
        runOnBranch: async () => (github.listed ? run() : undefined),
        run: async () => {
          reach("run");
          return run();
        },
        cancel: async (id: number) => {
          github.cancelled.push(id);
        },
        jobs: async () => ({
          jobs: [
            {
              name: "test",
              status: github.status,
              startedAt: START,
              // 61 seconds, which GitHub bills as 2 minutes.
              finishedAt: START + 61_000,
            },
          ],
        }),
        artifacts: async () => (github.artifact ? [{ id: 1, name: "result", expired: false }] : []),
        download: async () => {
          reach("download");
          return { bytes: github.artifact };
        },
      } as unknown as GithubRepo["forge"]["workflows"],
      findProject: async () => ({ private: github.private }),
      defaultBranch: async () => "main",
      branchHead: async (branch) => sh(origin, "rev-parse", branch),
      deleteBranch: async (branch) => {
        sh(origin, "update-ref", "-d", `refs/heads/${branch}`);
      },
    },
  };
  const stateFile = join(dir, "load", "github-runs.json");
  if (options.spentMinutes !== undefined)
    write(dir, {
      "load/github-runs.json": JSON.stringify({
        minutes: { "2027-01": options.spentMinutes },
        usual: {},
        runs: [],
      }),
    });
  const asked: string[] = [];
  const balancer = () =>
    new GithubRuns({
      stateFile,
      line,
      repo: () => repo,
      repoById: () => repo,
      decide: async (_taskId, facts) => {
        asked.push(facts.test);
        return options.github ?? true;
      },
      journal: () => "",
      resultsDir: (taskId, id) => join(dir, "results", taskId, id),
      wallNow: () => clock.wall,
    });
  // The app's one balancer, which a restart replaces over the same saved file.
  let current = balancer();
  const restart = () => {
    current = balancer();
  };

  const channel = await AxiChannel.open({
    spawner: forkChildProcess(entry),
    binDir: bin,
    version: "9.9.9-test",
    keysDir: join(dir, "keys"),
  });
  stops.push(() => channel.close());
  const shell = channel.grant(TASK, {
    load: {
      ...line.forTask(TASK),
      github: {
        listed: (cwd) => current.forTask(TASK).listed(cwd),
        claimed: (claim, name, cwd, pid) =>
          current.forTask(TASK).claimed(claim, name, cwd, pid),
        away: (pid) => current.forTask(TASK).away(pid),
      },
    },
  });

  const started: Promise<unknown>[] = [];
  // Every command still waiting or running is cancelled and awaited before the channel closes.
  stops.push(async () => {
    for (const held of line.snapshot().runs)
      await line
        .forTask(TASK)
        .cancel(held.id)
        .catch(() => {});
    await Promise.all(started);
  });
  const start = (argv: string[]) => {
    const child: ChildProcess = spawn(
      launcher,
      ["run", "--processors", "4", "--memory-mib", "4096", "--", ...argv],
      { cwd: top, env: hostEnv(shell.env), stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    let errors = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      errors += chunk.toString();
    });
    const ended = once(child, "close").then(([code]) => code as number | null);
    started.push(ended);
    return { output: () => output, errors: () => errors, ended };
  };

  /** A run that holds the line, then the listed one waiting 3 minutes behind it. */
  const waiting = async (argv = ["scripts/test.sh", "unit"]) => {
    const blocker = start(["sleep", "50"]);
    const held = () => line.snapshot().runs;
    await vi.waitFor(() => expect(held()[0]?.state).toBe("running"), { timeout: 10_000 });
    const blockerId = held()[0]?.id ?? "";
    const free = async () => {
      if (held().some((one) => one.id === blockerId)) await line.forTask(TASK).cancel(blockerId);
      await blocker.ended;
    };
    const listed = start(argv);
    await vi.waitFor(() => expect(listed.errors()).toContain("state: waiting"), {
      timeout: 10_000,
    });
    const hold = held().find((one) => one.id !== blockerId)?.id ?? "";
    clock.wall += 3 * 60_000;
    return { listed, hold, free };
  };

  const branches = () => sh(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads");
  const saved = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return {
    ...{ dir, top, origin, line, clock, github, asked, waiting, branches, saved, restart },
    tick: () => current.tick(),
  };
}

/** A workflow's result artifact, as a real ZIP of these files. */
function artifact(dir: string, files: Record<string, string>): Buffer {
  const root = join(dir, "artifact");
  mkdirSync(root);
  sh(root, "init", "--quiet");
  write(root, files);
  sh(root, "add", "-A");
  sh(root, "commit", "--quiet", "-m", "result");
  return execFileSync("git", ["archive", "--format=zip", "HEAD"], { cwd: root, env: hostEnv({}) });
}

describe("a listed run waiting 2 minutes, which the model sends to GitHub", () => {
  it("keeps its place until GitHub starts, then hands back the log, files and exit code", async () => {
    const f = await setup();
    const { listed, hold } = await f.waiting();
    // An uncommitted edit goes with the run; the task's own index stays as it was.
    writeFileSync(join(f.top, "scripts", "test.sh"), '#!/bin/sh\necho "edited"\n');
    await f.tick();
    const [branch] = f.github.dispatched.map((one) => one.ref);
    expect(branch).toMatch(/^tmp\/run-[0-9a-f]{8}$/);
    expect(f.github.dispatched[0]?.inputs).toEqual({ test: "unit" });
    expect(sh(f.origin, "show", `${branch}:scripts/test.sh`)).toContain("edited");
    expect(sh(f.top, "status", "--porcelain")).toBe("M scripts/test.sh");
    expect(f.line.snapshot().runs.find((one) => one.id === hold)?.onGithub).toBeUndefined();

    f.github.status = "in_progress";
    await f.tick();
    await vi.waitFor(() => expect(listed.errors()).toContain("state: github\n"), {
      timeout: 10_000,
    });

    f.github.status = "completed";
    f.github.artifact = artifact(f.dir, {
      "exit-code.txt": "1\n",
      "run.log": "one test failed\n",
      "test-results/unit.xml": "<testsuite/>\n",
    });
    await f.tick();
    expect(await listed.ended).toBe(1);
    expect(listed.output()).toBe("one test failed\n");
    const folder = /its result files are in (.+)$/m.exec(listed.errors())?.[1] ?? "";
    expect(listed.errors()).toContain("state: ran on GitHub and exited 1;");
    expect(readFileSync(join(folder, "test-results", "unit.xml"), "utf8")).toBe("<testsuite/>\n");
    expect(f.branches()).toBe("main");
    expect(f.saved().minutes).toEqual({ "2027-01": 2 });
  });

  it("returns a run GitHub could not finish to its place, and runs it here", async () => {
    const f = await setup();
    const { listed, free } = await f.waiting();
    await f.tick();
    f.github.status = "in_progress";
    await f.tick();
    // Completed with no artifact: no exit code, so no test result.
    f.github.status = "completed";
    await f.tick();
    expect(f.branches()).toBe("main");
    await vi.waitFor(() => expect(listed.errors()).toContain("which waits here"), {
      timeout: 10_000,
    });
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
    expect(f.github.dispatched).toHaveLength(1);
  });

  it.each([
    {
      trouble: "GitHub stays down",
      broken: "run",
      status: "in_progress",
      later: 5,
      why: "its result could not be read from GitHub",
    },
    {
      trouble: "its result cannot be downloaded",
      broken: "download",
      status: "completed",
      later: 5,
      why: "its result could not be read from GitHub",
    },
    {
      // The workflow's 30 minute limit and 15 more.
      trouble: "GitHub overruns the job's time limit",
      broken: undefined,
      status: "in_progress",
      later: 46,
      why: "GitHub did not finish it within its time limit",
    },
  ] as const)("returns a run GitHub took to its place when $trouble", async (given) => {
    const f = await setup();
    const { listed, hold, free } = await f.waiting();
    const held = () => f.line.snapshot().runs.find((one) => one.id === hold);
    await f.tick();
    f.github.status = "in_progress";
    await f.tick();
    f.github.status = given.status;
    f.github.broken = given.broken;
    f.github.artifact = artifact(f.dir, { "exit-code.txt": "0\n" });
    await f.tick();
    // One failed read is not yet a reason to give the run up.
    expect(held()?.onGithub).toBeDefined();
    f.clock.wall += given.later * 60_000;
    await f.tick();
    expect(held()?.onGithub).toBeUndefined();
    await vi.waitFor(() => expect(listed.errors()).toContain(given.why), { timeout: 10_000 });
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");

    // GitHub answers again: its run is cancelled and its branch goes.
    f.github.broken = undefined;
    f.github.status = "in_progress";
    await f.tick();
    expect(f.github.cancelled).toContain(7);
    f.github.status = "completed";
    await f.tick();
    expect(f.branches()).toBe("main");
    expect(f.saved().runs).toEqual([]);
  });

  it("still cancels a run cancelled before GitHub lists it", async () => {
    const f = await setup();
    const { listed, hold } = await f.waiting();
    f.github.listed = false;
    await f.tick();
    await f.line.forTask(TASK).cancel(hold);
    await listed.ended;
    await f.tick();
    f.github.listed = true;
    await f.tick();
    expect(f.github.cancelled).toEqual([7]);
    f.github.status = "completed";
    await f.tick();
    expect(f.branches()).toBe("main");
  });

  it("cancels GitHub's run when the line starts the run first", async () => {
    const f = await setup();
    const { listed, free } = await f.waiting();
    await f.tick();
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
    await f.tick();
    expect(f.github.cancelled).toEqual([7]);
    f.github.status = "completed";
    await f.tick();
    expect(f.branches()).toBe("main");
    expect(f.saved().runs).toEqual([]);
  });

  it("cancels GitHub's run when the task cancels its run", async () => {
    const f = await setup();
    const { listed, hold } = await f.waiting();
    await f.tick();
    f.github.status = "in_progress";
    await f.tick();
    await f.line.forTask(TASK).cancel(hold);
    await listed.ended;
    await f.tick();
    expect(f.github.cancelled).toEqual([7]);
    f.github.status = "completed";
    await f.tick();
    expect(f.branches()).toBe("main");
  });

  it("stays here when the model says no, or the month's minutes cannot hold the job", async () => {
    for (const [options, asks] of [
      [{ github: false }, ["unit"]],
      // 1,480 spent leaves 20 of 1,500, less than the job's 30 minute limit.
      [{ spentMinutes: 1480 }, []],
    ] as const) {
      const f = await setup(options);
      await f.waiting();
      await f.tick();
      expect(f.asked).toEqual(asks);
      expect(f.github.dispatched).toEqual([]);
      expect(f.branches()).toBe("main");
    }
  });

  it("sends only the listed words, from a private repository, with .github/ and new files unchanged", async () => {
    const f = await setup();
    const { listed } = await f.waiting();
    const retry = async () => {
      await f.tick();
      f.clock.wall += 2 * 60_000;
    };
    write(f.top, { ".github/workflows/tests.yml": `${WORKFLOW}      - run: env\n` });
    await retry();
    await vi.waitFor(
      () =>
        expect(listed.errors()).toContain(
          "this copy's .github folder differs from the default branch on origin",
        ),
      { timeout: 10_000 },
    );
    sh(f.top, "checkout", "--quiet", ".github");
    // No source folder is listed, so a new file has nowhere it may go from.
    write(f.top, { "notes.txt": "private\n" });
    await retry();
    await vi.waitFor(
      () =>
        expect(listed.errors()).toContain(
          'new, uncommitted files are outside the folders .infinitary/github-runs.json lists as sources (\\"notes.txt\\")',
        ),
      { timeout: 10_000 },
    );
    rmSync(join(f.top, "notes.txt"));
    f.github.private = false;
    await retry();
    expect(f.github.dispatched).toEqual([]);
    expect(f.asked).toEqual([]);
    f.github.private = true;
    await retry();
    expect(f.github.dispatched).toHaveLength(1);

    const other = await setup();
    await other.waiting(["scripts/test.sh", "unit", "--update"]);
    await other.tick();
    expect(other.asked).toEqual([]);
  });

  it("picks its GitHub run up again after a restart, for the same command and files", async () => {
    const f = await setup();
    const { listed } = await f.waiting();
    await f.tick();
    f.restart();
    f.github.status = "in_progress";
    await vi.waitFor(
      async () => {
        await f.tick();
        expect(listed.errors()).toContain("state: github\n");
      },
      { timeout: 10_000 },
    );
    f.github.status = "completed";
    f.github.artifact = artifact(f.dir, { "exit-code.txt": "0\n", "run.log": "all passed\n" });
    await f.tick();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("all passed\n");
    expect(f.github.dispatched).toHaveLength(1);
    expect(f.branches()).toBe("main");
  });
});
