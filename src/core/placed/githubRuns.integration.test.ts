import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LoadRun } from "@shared/load";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel } from "../axi/channel";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { type Codespaces, piped, type RunMachine, shellQuote, untar } from "./codespaces";
import type { OwnRunFacts } from "./githubRunChoice";
import { snapshotCopy } from "./githubRunCopy";
import { prepareRemote } from "./githubRunRemote";
import { GithubRuns } from "./githubRuns";
import { LoadLine } from "./loadLine";
import { type OwnComputers, ownComputers } from "./ownComputers";

vi.setConfig({ testTimeout: 40_000 });

// INA-64, INA-61's approved plan in the words of the ask ("This whole listing thing is
// weird"): a heavy run its starter declares able to leave (--can-leave --bring, the
// INFINITARY_LOAD_LEAVE variable, or `leave <id>` while it waits) goes to GitHub after 2
// minutes in line when the decision model says so. It runs on the working files, new ones
// included and ignored ones not, at the checkout's own path; log, exit code and declared
// outputs come back without replacing a file changed meanwhile. Named facts keep it here,
// and cancel, restart and a GitHub failure behave as for any waiting run.
// Fixture: the real launcher, task channel, line, and the real scripts, rsync and tar of a
// sent run, on a second folder of this computer standing in for GitHub's machine; the
// recorded busy Mac reading (loadLine.integration.test.ts) for capacity. GitHub's API, the
// decision model and Gitleaks are stand-ins.
// Failure: an undeclared or kept run leaves, a run starts twice, loses its output or exit
// code, overwrites a changed file, keeps running on GitHub after a cancel, or spends past
// the free allowance.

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
const TASK = "INA-64";
const MIB = 1024 ** 2;

/**
 * A home server's readings, 15,888 MiB with 8 processors: with 9,407 MiB left the line gives
 * a run 7,818 MiB, and with 4,403 MiB left, all its services up, 2,814 MiB.
 */
const SERVER = { id: "f751fbe4-9376-4a58-8dd9-ef8c73f4f1c3", label: "server" };
const roomy = { usedMib: 6481 };
const full = { usedMib: 11_485 };

/** systemd-run and systemctl as the scripts call them, over plain process groups. */
const SYSTEMD_RUN = `#!/bin/bash
wait= unit=
while [ "\${1#-}" != "$1" ]; do
  case $1 in
    --wait) wait=1 ;;
    --unit=*) unit=\${1#--unit=} ;;
    -p) printf '%s\\n' "$2" >>"$HOME/$unit.properties"; shift ;;
  esac
  shift
done
case "$*" in *' <>/dev/kvm') [ -f "$HOME/kvm" ]; exit ;; esac
if [ -n "$wait" ]; then "$@"; exit; fi
setsid "$@" </dev/null >/dev/null 2>&1 &
echo $! >"$HOME/$unit"
`;
const SYSTEMCTL = `#!/bin/bash
# As systemd does, a stop that names a unit it does not hold stops none of those it names.
if [ "$2" = stop ]; then
  for unit in "\${@:3}"; do [ -f "$HOME/$unit" ] || exit 5; done
fi
for word; do [ ! -f "$HOME/$word" ] || pid=$(cat "$HOME/$word"); done
case "$*" in
  *is-active*) kill -0 "$pid" 2>/dev/null ;;
  *ControlGroup*) echo "/../../..$HOME/cgroup" ;;
  *stop*) [ -z "$pid" ] || { pkill -KILL -P "$pid"; kill -KILL "$pid"; } ;;
esac
`;
const START = Date.UTC(2027, 0, 5, 9);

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

/**
 * A checked-out submodule with a submodule of its own, as a Gradle build that
 * includes another repository's library has it.
 */
function addSubmodules(top: string): void {
  const library = (name: string, files: Record<string, string>) => {
    const at = join(dirname(top), name);
    mkdirSync(at);
    sh(at, "init", "--quiet", "--initial-branch=main");
    write(at, files);
    sh(at, "add", "-A");
    sh(at, "commit", "--quiet", "-m", name);
    return at;
  };
  const add = (into: string, from: string, path: string) =>
    sh(into, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", from, path);
  const inner = library("inner", { "schema.json": "{}\n" });
  const outer = library("library", {
    ".gitignore": "local.properties\n",
    "build.gradle.kts": "plugins {}\n",
  });
  add(outer, inner, "spec");
  sh(outer, "commit", "--quiet", "-am", "spec");
  add(top, outer, "third_party/library");
  sh(
    join(top, "third_party/library"),
    ...["-c", "protocol.file.allow=always", "submodule", "update", "--init", "--quiet"],
  );
  sh(top, "commit", "--quiet", "-am", "library");
}

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name));

type Setup = {
  github?: boolean;
  usedCoreHours?: number;
  unreachable?: boolean;
  /** Runs while the copy is scanned, after it was read. */
  scanning?: (top: string) => void;
  /** One of the person's own computers, by its reading and what the model says of it. */
  own?: { usedMib: number; busy?: boolean; refuses?: string; soon?: boolean };
};

async function setup(options: Setup = {}) {
  const dir = scratchDir("infinitary-github-runs-");
  const top = join(dir, "work");
  const remoteRoot = join(dir, "remote");
  const remoteHome = join(dir, "remote-home");
  const gate = join(dir, "gate");
  const heldHere = join(dir, "held-here");
  for (const folder of [top, remoteRoot, remoteHome, join(dir, "home")]) mkdirSync(folder);
  sh(top, "init", "--quiet", "--initial-branch=main");
  write(top, {
    ".gitignore": "out/\nsecrets.env\n",
    // The command waits for the gate on GitHub's side alone, so a test can act while it runs.
    "scripts/test.sh": `#!/bin/sh
case "$PWD" in
  ${shellQuote(remoteRoot)}*)
    echo "there: $PWD"
    echo $$ >${shellQuote(join(dir, "remote.pid"))}
    while [ ! -f ${shellQuote(gate)} ]; do sleep 0.1; done
    mkdir -p out && cat new.txt >out/result.txt 2>/dev/null
    [ ! -f secrets.env ] || echo "the ignored file arrived"
    exit "$(cat ${shellQuote(gate)})" ;;
  *)
    echo "ran here"
    while [ -f ${shellQuote(heldHere)} ]; do sleep 0.1; done ;;
esac
`,
  });
  sh(top, "add", "-A");
  sh(top, "commit", "--quiet", "-m", "base");

  const clock = { wall: START };
  const line = new LoadLine({
    stateFile: join(dir, "load", "holds.json"),
    now: () => 0,
    wallClock: () => clock.wall,
    // A kept claim ends here rather than at the app's 30 seconds.
    claimHoldMs: 500,
  });
  stops.push(() => line.dispose());
  line.observe(busy, null);

  const github = {
    opened: [] as number[],
    stopped: [] as string[],
    scanned: 0,
    /** A named machine does not finish starting until this is called. */
    starting: undefined as Promise<void> | undefined,
  };
  const machine = (cores: number): RunMachine => ({
    name: `machine-${cores}`,
    cores,
    root: remoteRoot,
    run: (script, signal) =>
      piped("bash", ["-s"], `export HOME=${shellQuote(remoteHome)}\n${script}`, signal),
    send: async (folder, to, files, signal) => {
      const { code } = await piped(
        "rsync",
        ["-a", "--checksum", "--from0", "--files-from=-", `${folder}/`, `${to}/`],
        files.join("\0"),
        signal,
      );
      if (code !== 0) throw new Error("rsync failed");
    },
    fetch: (from, paths, into, signal) =>
      untar("tar", ["-C", from, "-czf", "-", "--", ...paths], into, signal),
  });
  const codespaces: Codespaces = {
    account: async () =>
      options.unreachable
        ? { why: "GitHub could not be reached (connect ETIMEDOUT)" }
        : {
            login: "owner",
            freeCoreHours: 120,
            ...(options.usedCoreHours === undefined
              ? {}
              : { usedCoreHours: options.usedCoreHours }),
          },
    open: async (cores, named, signal) => {
      github.opened.push(cores);
      await named(`machine-${cores}`, cores);
      await github.starting;
      signal.throwIfAborted();
      return machine(cores);
    },
    reopen: async () => machine(2),
    running: async () => machine(2),
    stop: async (name) => {
      github.stopped.push(name);
    },
  };

  const programs = join(dir, "programs");
  mkdirSync(programs);
  writeFileSync(join(programs, "systemd-run"), SYSTEMD_RUN, { mode: 0o755 });
  writeFileSync(join(programs, "systemctl"), SYSTEMCTL, { mode: 0o755 });
  const own = { ...options.own, facts: [] as OwnRunFacts[], peaks: new Map<string, number>() };
  const lent: LoadRun = {
    id: "0b7f4a52-8f5b-4c0e-9a55-0f6f3c1d2e4a",
    taskId: "INA-1",
    demand: { cpu: 2, memoryBytes: 2048 * MIB },
    state: "running",
    ahead: 0,
  };
  const computers: OwnComputers = {
    ...ownComputers({
      snapshot: () => ({
        computers: [
          {
            computerId: SERVER.id,
            label: SERVER.label,
            reading: {
              status: "fresh",
              ageMs: 0,
              memoryUsedBytes: (own.usedMib ?? 0) * MIB,
              observation: {
                epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
                sequence: 1,
                status: "sampled",
                sampleMs: 2000,
                cpu: { logicalCpus: 8, idleFraction: 0.9 },
                memory: {
                  totalBytes: 15_888 * MIB,
                  freeBytes: 4475 * MIB,
                  availableBytes: (15_888 - (own.usedMib ?? 0)) * MIB,
                  memoryPressure: "normal",
                },
              },
            },
            load: { status: "fresh", runs: own.busy ? [lent] : [] },
          },
        ],
      }),
      takesWork: () => true,
      comingTo: () => false,
      refusal: async () => own.refuses,
      sooner: async (_taskId, facts) => {
        own.facts.push(facts);
        return !own.soon;
      },
      addresses: () => [],
      sshOptions: () => null,
      sockets: async () => dir,
      now: () => clock.wall,
    }),
    open: async () => ({
      ...machine(8),
      label: SERVER.label,
      run: (script, signal) =>
        piped(
          "bash",
          ["-s"],
          `export HOME=${shellQuote(remoteHome)} PATH=${shellQuote(programs)}:"$PATH"\n${script}`,
          signal,
        ),
    }),
  };

  const asked: number[] = [];
  const contained: string[] = [];
  const stateFile = join(dir, "load", "github-runs.json");
  const balancer = (handOver = (id: string, computer?: string) => line.handOver(id, computer)) => {
    const runs = new GithubRuns({
      stateFile,
      line: {
        snapshot: () => line.snapshot(),
        handOver,
        peak: (id) => {
          const peakBytes = own.peaks.get(id);
          return peakBytes === undefined ? undefined : { peakBytes, readings: 20 };
        },
        githubDone: (id) => line.githubDone(id),
        takeBack: (id) => line.takeBack(id),
        takeContainerRuns: () => contained.splice(0),
      },
      codespaces,
      home: join(dir, "home"),
      scan: async (folder) => {
        github.scanned++;
        options.scanning?.(top);
        return filesUnder(folder)
          .find((file) => readFileSync(file, "utf8").includes("AKIAQ3EGRIT7ZLBXMN4P"))
          ?.slice(folder.length + 1);
      },
      decide: async (_taskId, facts) => {
        asked.push(facts.machineCores);
        return options.github ?? true;
      },
      journal: () => "",
      resultsDir: (taskId, id) => join(dir, "results", taskId, id),
      wallNow: () => clock.wall,
      pollMs: 50,
    });
    if (options.own) runs.attachComputers(computers);
    return runs;
  };
  // The app's one balancer, which a restart replaces over the same saved file.
  let current = balancer();
  const restart = () => {
    current.dispose();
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
        claimed: (run, declared, cwd, pid) =>
          current.forTask(TASK).claimed(run, declared, cwd, pid),
        program: (hold, argv) => current.forTask(TASK).program(hold, argv),
        leave: (hold, bring, needsKvm) => current.forTask(TASK).leave(hold, bring, needsKvm),
        ended: (hold, code) => current.forTask(TASK).ended(hold, code),
        away: (pid) => current.forTask(TASK).away(pid),
      },
    },
  });

  const started: Promise<unknown>[] = [];
  // Every command still waiting or running is cancelled and awaited before the channel closes.
  stops.push(async () => {
    writeFileSync(gate, "0");
    for (const held of line.snapshot().runs)
      await line
        .forTask(TASK)
        .cancel(held.id)
        .catch(() => {});
    await Promise.all(started);
    current.dispose();
  });

  const command = (args: string[], env: Record<string, string> = {}, cwd = top) => {
    const child: ChildProcess = spawn(launcher, args, {
      cwd,
      env: hostEnv({ ...shell.env, ...env }),
      stdio: ["ignore", "pipe", "pipe"],
    });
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

  const held = () => line.snapshot().runs;
  /** A run that holds the line, then the given one waiting 3 minutes behind it. */
  const waiting = async (
    given: {
      flags?: string[];
      argv?: string[];
      cpu?: number;
      memoryMib?: number;
      env?: Record<string, string>;
      says?: string;
      cwd?: string;
    } = {},
  ) => {
    const before = new Set(held().map((one) => one.id));
    const run = (
      flags: string[],
      argv: string[],
      cpu: number,
      env?: Record<string, string>,
      { memoryMib = 4096, cwd }: { memoryMib?: number; cwd?: string } = {},
    ) =>
      command(
        ["run", "--processors", String(cpu), "--memory-mib", `${memoryMib}`, ...flags, "--"].concat(
          argv,
        ),
        env,
        cwd,
      );
    const blocker = run([], ["sleep", "50"], 4);
    await vi.waitFor(() => expect(held()[0]?.state).toBe("running"), { timeout: 10_000 });
    const blockerId = held()[0]?.id ?? "";
    const free = async () => {
      if (held().some((one) => one.id === blockerId)) await line.forTask(TASK).cancel(blockerId);
      await blocker.ended;
    };
    const listed = run(
      given.flags ?? ["--can-leave", "--bring", "out"],
      given.argv ?? ["scripts/test.sh"],
      given.cpu ?? 2,
      given.env,
      given,
    );
    await vi.waitFor(() => expect(listed.errors()).toContain(given.says ?? "state: waiting"), {
      timeout: 10_000,
    });
    const hold =
      held().find((one) => one.id !== blockerId && !before.has(one.id) && one.demand.cpu !== 4)
        ?.id ?? "";
    clock.wall += 3 * 60_000;
    return { listed, hold, free };
  };

  /** Passes until the check holds: claims, program words and the send are all asynchronous. */
  const until = (check: () => unknown) =>
    vi.waitFor(
      async () => {
        await current.tick();
        await check();
      },
      { timeout: 15_000, interval: 100 },
    );
  // The command starts there before its start is saved, and a restart in between forgets the run.
  const onGithub = () =>
    until(() => {
      expect(existsSync(join(dir, "remote.pid"))).toBe(true);
      const { runs } = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(runs.at(-1)?.phase).toMatch(/running|done/);
    });
  const remoteAlive = () => {
    try {
      process.kill(Number(readFileSync(join(dir, "remote.pid"), "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  return {
    ...{ dir, top, line, clock, github, asked, contained, gate, heldHere, own, remoteHome },
    ...{ command, waiting, until, onGithub, remoteAlive, restart, balancer },
    saved: () => JSON.parse(readFileSync(stateFile, "utf8")),
  };
}

describe("a declared run waiting 2 minutes, which the model sends to GitHub", () => {
  it("runs the working files at the same path and brings back log, outputs and exit code", async () => {
    const f = await setup();
    // Never committed, one of them ignored.
    write(f.top, { "new.txt": "uncommitted\n", "secrets.env": "KEY=1\n" });
    const { listed, hold } = await f.waiting();
    await f.onGithub();
    expect(f.line.snapshot().runs.find((one) => one.id === hold)?.onGithub).toBeDefined();
    writeFileSync(f.gate, "7");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(7);
    expect(listed.output()).toBe(`there: ${join(f.dir, "remote")}${f.top}\n`);
    expect(listed.errors()).toContain("state: ran on GitHub and exited 7");
    expect(readFileSync(join(f.top, "out", "result.txt"), "utf8")).toBe("uncommitted\n");
    expect(sh(f.top, "status", "--porcelain")).toBe("?? new.txt");
    expect(f.github.opened).toEqual([2]);
  });

  // INA-93: "include a checked-out submodule's files in snapshotCopy and exportTree".
  it("sends a checked-out submodule's files as they stand, its own submodules' too", async () => {
    const f = await setup();
    addSubmodules(f.top);
    write(f.top, {
      "third_party/library/build.gradle.kts": 'plugins { id("edited") }\n',
      "third_party/library/New.kt": "uncommitted\n",
      "third_party/library/local.properties": "sdk.dir=/opt/sdk\n",
    });
    const before = sh(f.top, "status", "--porcelain");
    const { listed } = await f.waiting();
    await f.onGithub();
    const there = (path: string) => join(f.dir, "remote", f.top, "third_party/library", path);
    expect(readFileSync(there("build.gradle.kts"), "utf8")).toBe('plugins { id("edited") }\n');
    expect(readFileSync(there("New.kt"), "utf8")).toBe("uncommitted\n");
    expect(readFileSync(there("spec/schema.json"), "utf8")).toBe("{}\n");
    expect(existsSync(there("local.properties"))).toBe(false);
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(0);
    expect(sh(f.top, "status", "--porcelain")).toBe(before);
  });

  // The same code is what a failure on GitHub and a restart are matched by.
  it("reads an edit inside a submodule's submodule as different code", async () => {
    const f = await setup();
    addSubmodules(f.top);
    const committed = await snapshotCopy(f.top);
    write(f.top, { "third_party/library/spec/schema.json": "[]\n" });
    const edited = await snapshotCopy(f.top);
    expect(committed).toHaveProperty("tree");
    expect(edited).toHaveProperty("tree");
    expect(edited).not.toEqual(committed);
  });

  // "The working copy as it stands" (docs/heavy-runs.md, "What is sent and brought back").
  it("reads a same-size edit made in the second git last wrote its index", async () => {
    const f = await setup();
    // Git's own record of the file then matches it in size and second, as after a quick edit.
    sh(f.top, "config", "core.trustctime", "false");
    const second = new Date(START - 365 * 86_400_000);
    const stamp = (path: string) => utimesSync(join(f.top, path), second, second);
    write(f.top, { "schema.json": "{}\n" });
    stamp("schema.json");
    sh(f.top, "add", "schema.json");
    stamp(".git/index");
    const added = await snapshotCopy(f.top);
    write(f.top, { "schema.json": "[]\n" });
    stamp("schema.json");
    const edited = await snapshotCopy(f.top);
    expect(added).toHaveProperty("tree");
    expect(edited).not.toEqual(added);
  });

  it("leaves a file changed here since the send, and keeps GitHub's version beside the log", async () => {
    const f = await setup();
    write(f.top, { "new.txt": "from GitHub\n", "out/result.txt": "as sent\n" });
    const { listed } = await f.waiting();
    await f.onGithub();
    write(f.top, { "out/result.txt": "changed here\n" });
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(0);
    expect(readFileSync(join(f.top, "out", "result.txt"), "utf8")).toBe("changed here\n");
    const [kept] = filesUnder(join(f.dir, "results")).filter((file) => file.includes("/kept/"));
    expect(readFileSync(kept as string, "utf8")).toBe("from GitHub\n");
  });

  it("protects an output edited after the copy was read, while it is still being scanned", async () => {
    const f = await setup({
      scanning: (top) => write(top, { "out/result.txt": "changed while scanned\n" }),
    });
    write(f.top, { "new.txt": "from GitHub\n", "out/result.txt": "as sent\n" });
    const { listed } = await f.waiting();
    await f.onGithub();
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(0);
    expect(readFileSync(join(f.top, "out", "result.txt"), "utf8")).toBe("changed while scanned\n");
  });

  it("asks the decision model before it reads or scans the copy", async () => {
    const f = await setup({ github: false });
    await f.waiting();
    await f.until(() => expect(f.asked).toHaveLength(1));
    expect(f.github.scanned).toBe(0);
    expect(f.github.opened).toEqual([]);
  });

  it("gives an out-of-memory exit on GitHub as the program's own, not a signal here", async () => {
    const f = await setup();
    const { listed } = await f.waiting();
    await f.onGithub();
    writeFileSync(f.gate, "137");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(137);
    expect(listed.errors()).toContain("state: ran on GitHub and exited 137");
    expect(listed.errors()).not.toContain("ended: signal");
  });

  it("stops and counts a machine still starting when the line takes its run", async () => {
    const f = await setup();
    let started = () => {};
    f.github.starting = new Promise<void>((done) => {
      started = done;
    });
    const { listed, free } = await f.waiting();
    await f.until(() => expect(f.github.opened).toEqual([2]));
    await free();
    expect(await listed.ended).toBe(0);
    await f.until(() => expect(f.saved().runs).toEqual([]));
    f.clock.wall += 3 * 60_000;
    await f.until(() => expect(f.github.stopped).toEqual(["machine-2"]));
    expect(f.saved().usage["2027-01"]).toBe(3 * 60 * 2);
    started();
  });

  it("does not stop a kept machine a new run is waiting to start", async () => {
    const f = await setup();
    const first = await f.waiting();
    await f.onGithub();
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    await first.listed.ended;
    await first.free();

    let started = () => {};
    f.github.starting = new Promise<void>((done) => {
      started = done;
    });
    write(f.top, { "new.txt": "again\n" });
    await f.waiting();
    await f.until(() => expect(f.github.opened).toEqual([2, 2]));
    f.clock.wall += 4 * 60_000;
    for (let pass = 0; pass < 3; pass++) await f.until(() => {});
    expect(f.github.stopped).toEqual([]);
    started();
  });

  it("stops a run nobody asks for again after a restart, and then sends others", async () => {
    const f = await setup();
    const first = await f.waiting();
    await f.onGithub();
    f.restart();
    await f.line.forTask(TASK).cancel(first.hold);
    await first.listed.ended;
    await first.free();
    expect(f.remoteAlive()).toBe(true);
    f.clock.wall += 10 * 60_000 + 1;
    await f.until(() => expect(f.remoteAlive()).toBe(false));
    f.clock.wall += 3 * 60_000;
    await f.until(() => expect(f.github.stopped).toEqual(["machine-2"]));
    await f.waiting({ argv: ["scripts/test.sh", "another"] });
    await f.until(() => expect(f.github.opened).toHaveLength(2));
  });

  it("gives its GitHub run to one of two wrappers of the command rejoining after a restart", async () => {
    const f = await setup();
    await f.waiting();
    await f.onGithub();
    f.restart();
    const handed: string[] = [];
    const after = f.balancer((id) => {
      handed.push(id);
      return true;
    });
    stops.push(() => after.dispose());
    // The digest the wrapper sends for `scripts/test.sh`, claimed by two at once.
    const command = createHash("sha256").update("scripts/test.sh\0").digest("hex");
    await Promise.all(
      ["one", "two"].map((id, index) =>
        after
          .forTask(TASK)
          .claimed({ id, state: "waiting" }, { command, leave: "out" }, f.top, index + 2),
      ),
    );
    // Either may read the working copy first, so either may take the run.
    expect(handed).toHaveLength(1);
    expect(["one", "two"]).toContain(handed[0]);
  });

  it.each([
    ["the environment variable", { flags: [], env: { INFINITARY_LOAD_LEAVE: "out" } }],
    ["a late declaration by id", { flags: [] }],
  ])("takes a run declared through %s", async (how, given) => {
    const f = await setup();
    const { listed, hold } = await f.waiting(given);
    if (how.startsWith("a late")) {
      await f.until(() => expect(f.asked).toEqual([]));
      expect(await f.command(["leave", hold, "--bring", "out"]).ended).toBe(0);
    }
    await f.onGithub();
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(0);
    expect(listed.errors()).toContain("state: ran on GitHub");
  });

  it.each([
    ["not declared", { flags: [] }],
    ["declared kept here", { flags: ["--here"], env: { INFINITARY_LOAD_LEAVE: "none" } }],
  ])("never sends a run %s", async (_how, given) => {
    const f = await setup();
    const { listed, free } = await f.waiting(given);
    for (let pass = 0; pass < 10; pass++) await f.until(() => {});
    expect(f.asked).toEqual([]);
    expect(f.github.opened).toEqual([]);
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
  });

  it.each([
    [
      "names a home path outside the checkout",
      {},
      (f: Awaited<ReturnType<typeof setup>>) => [
        "scripts/test.sh",
        `--config=${join(f.dir, "home", "notes")}`,
      ],
      "which GitHub's machine does not have",
    ],
    [
      "holds a secret in a new file",
      {},
      (f: Awaited<ReturnType<typeof setup>>) => {
        write(f.top, { "config.txt": "aws_access_key_id = AKIAQ3EGRIT7ZLBXMN4P\n" });
        return ["scripts/test.sh"];
      },
      "the secret scan found a secret in",
    ],
    [
      "has a file over 50 MB",
      {},
      (f: Awaited<ReturnType<typeof setup>>) => {
        writeFileSync(join(f.top, "big.bin"), Buffer.alloc(50 * 1024 * 1024 + 1));
        return ["scripts/test.sh"];
      },
      "is over 50 MB",
    ],
    [
      "has a submodule that is not checked out",
      {},
      (f: Awaited<ReturnType<typeof setup>>) => {
        addSubmodules(f.top);
        sh(f.top, "submodule", "deinit", "--quiet", "--force", "third_party/library");
        return ["scripts/test.sh"];
      },
      `third_party/library\\" is a submodule that is not checked out`,
    ],
    [
      "has a repository inside it that is no submodule",
      {},
      (f: Awaited<ReturnType<typeof setup>>) => {
        const clone = join(f.top, "clone");
        mkdirSync(clone);
        sh(clone, "init", "--quiet");
        sh(clone, "commit", "--quiet", "--allow-empty", "-m", "own");
        return ["scripts/test.sh"];
      },
      `clone\\" is a repository inside the working copy, not a submodule`,
    ],
    [
      "cannot reach GitHub",
      { unreachable: true },
      () => ["scripts/test.sh"],
      "GitHub could not be reached",
    ],
    [
      // 4 cores for the longest run and the idle time after it take 4.2 core-hours.
      "would pass the free core-hours",
      { usedCoreHours: 118 },
      () => ["scripts/test.sh"],
      "core-hours are nearly used up",
    ],
  ])("keeps a run that %s, saying why", async (_name, options, argv, why) => {
    const f = await setup(options);
    // The argv depends on the fixture, so it is made before the run waits.
    const words = argv(f);
    const { listed, free } = await f.waiting({ argv: words, cpu: 4 });
    await f.until(() => expect(listed.errors()).toContain(why));
    expect(f.github.opened).toEqual([]);
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
  });

  it("takes a 4-core machine for a run declaring more than 2 processors", async () => {
    const f = await setup();
    await f.waiting({ cpu: 4 });
    await f.onGithub();
    expect(f.github.opened).toEqual([4]);
  });

  it("keeps a command whose earlier run used a container", async () => {
    const f = await setup({ github: false });
    const first = await f.waiting();
    await f.until(() => expect(f.asked).toHaveLength(1));
    f.contained.push(first.hold);
    await f.until(() => expect(f.contained).toEqual([]));
    await first.free();
    await first.listed.ended;

    const second = await f.waiting();
    await f.until(() => expect(second.listed.errors()).toContain("used a container"));
    expect(f.asked).toHaveLength(1);
  });

  it("keeps a command that failed on GitHub and passed here with the same code", async () => {
    const f = await setup();
    const first = await f.waiting();
    await f.onGithub();
    writeFileSync(f.gate, "1");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await first.listed.ended).toBe(1);
    await first.free();

    // The same code is not sent again; it runs here and passes.
    const second = await f.waiting();
    await f.until(() => expect(second.listed.errors()).toContain("already failed it on this code"));
    await second.free();
    expect(await second.listed.ended).toBe(0);

    write(f.top, { "new.txt": "fixed\n" });
    const third = await f.waiting();
    await f.until(() => expect(third.listed.errors()).toContain("passed here with the same code"));
    expect(f.github.opened).toHaveLength(1);
  });

  it("stops the command on GitHub when the task cancels its run", async () => {
    const f = await setup();
    const { listed, hold } = await f.waiting();
    await f.onGithub();
    expect(f.remoteAlive()).toBe(true);
    await vi.waitFor(() => expect(listed.errors()).toContain("state: github\n"), {
      timeout: 10_000,
    });
    await f.line.forTask(TASK).cancel(hold);
    await listed.ended;
    expect(listed.errors()).toContain("ended this run after it was sent to another machine");
    await f.until(() => expect(f.remoteAlive()).toBe(false));
    expect(existsSync(join(f.top, "out"))).toBe(false);
  });

  it("picks its GitHub run up again after a restart, for the same command and files", async () => {
    const f = await setup();
    const first = await f.waiting();
    await f.onGithub();
    f.restart();
    // The restart ends the waiting wrapper; the same command joins again.
    await f.line.forTask(TASK).cancel(first.hold);
    await first.listed.ended;
    rmSync(join(f.dir, "remote.pid"), { force: true });
    const again = await f.waiting({ says: "state: github" });
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await again.listed.ended).toBe(0);
    expect(again.listed.errors()).toContain("state: ran on GitHub");
    expect(f.github.opened).toHaveLength(1);
  });

  it("stops an unused machine and counts its idle time", async () => {
    const f = await setup();
    const { listed } = await f.waiting();
    await f.onGithub();
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    await listed.ended;
    f.clock.wall += 3 * 60_000;
    await f.until(() => expect(f.github.stopped).toEqual(["machine-2"]));
    // Counted by the clock the run used: the 3 idle minutes on 2 cores, in core-seconds.
    expect(f.saved().usage["2027-01"]).toBe(3 * 60 * 2);
  });
});

describe("the files of other working copies on GitHub's machine", () => {
  it.each([
    ["removed when its disk is short", 1, false],
    ["kept, with their caches, while it has room", 50 * 1024 * 1024, true],
  ])("are %s", async (_how, freeKb, kept) => {
    const dir = scratchDir("infinitary-github-disk-");
    const root = join(dir, "remote");
    const sent = join(dir, "sent");
    write(sent, { "a.txt": "a\n" });
    mkdirSync(root);
    const machine: RunMachine = {
      name: "machine-2",
      cores: 2,
      root,
      // The disk's free space is the one fact a test cannot make; the script is the real one.
      run: (script, signal) =>
        piped(
          "bash",
          ["-s"],
          `export HOME=${shellQuote(dir)}\ndf() { printf 'h\\nfs 1 1 %s 1%% /\\n' ${freeKb}; }\n${script}`,
          signal,
        ),
      send: async (folder, to, files) => {
        await piped(
          "rsync",
          ["-a", "--from0", "--files-from=-", `${folder}/`, `${to}/`],
          files.join("\0"),
        );
      },
      fetch: async () => {},
    };
    const prepare = (id: string, top: string) =>
      prepareRemote(
        machine,
        { id, top, cwd: top, outputs: [] },
        sent,
        ["a.txt"],
        "true",
        AbortSignal.timeout(30_000),
      );
    await prepare("first", "/work/first");
    await prepare("second", "/work/second");
    expect(existsSync(join(root, "work", "first", "a.txt"))).toBe(kept);
    expect(existsSync(join(root, "work", "second", "a.txt"))).toBe(true);
  });
});

// INA-106: "After a build has waited 2 minutes, the captain's router keeps it on dabba if its
// turn is likely soon. Otherwise it sends it to H Dabba if that has room and the tools, then to
// a Codespace under today's rules, else it leaves it waiting", with room judged "by measured
// peaks, not the declaration alone".
// INA-121: "I think one run per computer is limiting" that computer; "it has memory, it has
// compute. Why not make use of it?": it holds as many runs as it has room for.
// The memory ceiling itself is the kernel's and systemd's; here a stand-in records what is asked.
describe("a declared run waiting 2 minutes while another of the person's computers is free", () => {
  const inUnit = (f: Awaited<ReturnType<typeof setup>>) =>
    readdirSync(f.remoteHome).filter((name) =>
      /^infinitary-run-\w+\.service\.properties$/.test(name),
    );

  it("goes there under a memory ceiling and brings back log, outputs and exit code", async () => {
    const f = await setup({ own: roomy });
    write(f.top, { "new.txt": "uncommitted\n" });
    const { listed, hold } = await f.waiting();
    await f.onGithub();
    expect(f.line.snapshot().runs.find((one) => one.id === hold)?.onGithub?.computer).toBe(
      "server",
    );
    const [unit = ""] = inUnit(f);
    // The 4,096 MiB it declares, which the 7,818 MiB of room holds.
    expect(readFileSync(join(f.remoteHome, unit), "utf8")).toContain(`MemoryMax=${4096 * MIB}\n`);
    writeFileSync(f.gate, "7");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(7);
    expect(listed.output()).toBe(`there: ${join(f.dir, "remote")}${f.top}\n`);
    expect(listed.errors()).toContain("state: ran on server and exited 7");
    expect(readFileSync(join(f.top, "out", "result.txt"), "utf8")).toBe("uncommitted\n");
    expect(f.github).toMatchObject({ opened: [], scanned: 0 });
  });

  it("stays, with GitHub not asked either, when its turn is likely soon", async () => {
    const f = await setup({ own: { ...roomy, soon: true } });
    const { listed, free } = await f.waiting();
    await f.until(() => expect(f.own.facts).toHaveLength(1));
    await f.until(() => {});
    expect(f.asked).toEqual([]);
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
  });

  it.each([
    ["has too little memory free for it", full],
    ["runs its own heavy work", { ...roomy, busy: true }],
    ["lacks a program the project needs", { ...roomy, refuses: "server does not have adb" }],
  ])("goes to GitHub when that computer %s", async (_why, own) => {
    const f = await setup({ own });
    await f.waiting();
    await f.onGithub();
    expect(f.github.opened).toEqual([2]);
    expect(inUnit(f)).toEqual([]);
  });

  it("fits by what the command was measured at here, not by what it declares", async () => {
    const f = await setup({ own: full, github: false });
    const first = await f.waiting();
    await f.until(() => expect(f.asked).toHaveLength(1));
    f.own.peaks.set(first.hold, 2048 * MIB);
    // A run that ends between two passes is not measured, so it stays until one has seen it.
    writeFileSync(f.heldHere, "");
    await first.free();
    await f.until(() =>
      expect(f.line.snapshot().runs.find((one) => one.id === first.hold)?.state).toBe("running"),
    );
    await f.until(() => {});
    rmSync(f.heldHere);
    await first.listed.ended;
    await f.until(() =>
      expect(Object.values(f.saved().commands)).toContainEqual(
        expect.objectContaining({ peaks: [2048 * MIB] }),
      ),
    );

    const second = await f.waiting();
    await f.onGithub();
    expect(f.line.snapshot().runs.find((one) => one.id === second.hold)?.onGithub?.computer).toBe(
      "server",
    );
    // Never more than the 2,814 MiB of room, though it declares 4,096.
    const [unit = ""] = inUnit(f);
    const asked = readFileSync(join(f.remoteHome, unit), "utf8");
    expect(Number(/MemoryMax=(\d+)/.exec(asked)?.[1])).toBeLessThanOrEqual(2815 * MIB);
  });

  /** Another task's working copy of the same project. */
  const another = (f: Awaited<ReturnType<typeof setup>>, name: string) => {
    const cwd = join(f.dir, name);
    sh(f.top, "worktree", "add", "--quiet", "--detach", cwd);
    return cwd;
  };
  const sentThere = (f: Awaited<ReturnType<typeof setup>>, hold: string) =>
    f.line.snapshot().runs.find((one) => one.id === hold)?.onGithub?.computer;

  it("holds runs of several working copies together, and sends GitHub the one that does not fit", async () => {
    const f = await setup({ own: roomy });
    const first = await f.waiting({ memoryMib: 3072 });
    await f.until(() => expect(sentThere(f, first.hold)).toBe("server"));
    const second = await f.waiting({ memoryMib: 3072, cwd: another(f, "second") });
    await f.until(() => expect(sentThere(f, second.hold)).toBe("server"));
    expect(sentThere(f, first.hold)).toBe("server");
    expect(f.github.opened).toEqual([]);
    // 7,818 MiB of room less 3,072 for each leaves 1,674.
    await f.waiting({ memoryMib: 3072, cwd: another(f, "third") });
    await f.until(() => expect(f.github.opened).toEqual([2]));
    // Not even set up there: the room was counted before its files were sent.
    const setUp = readdirSync(f.remoteHome).filter((name) =>
      name.endsWith("-setup.service.properties"),
    );
    expect(setUp).toHaveLength(2);
    expect(inUnit(f)).toHaveLength(2);

    writeFileSync(f.gate, "0");
    expect(await first.listed.ended).toBe(0);
    expect(await second.listed.ended).toBe(0);
    expect(first.listed.output()).toBe(`there: ${join(f.dir, "remote")}${f.top}\n`);
    expect(second.listed.output()).toBe(
      `there: ${join(f.dir, "remote")}${join(f.dir, "second")}\n`,
    );
  });

  it("counts the memory a run there already uses once", async () => {
    const f = await setup({ own: roomy });
    // What the kernel says of a unit whose programs hold 3 GiB, beside file cache it can drop.
    write(f.remoteHome, {
      "cgroup/memory.stat": `anon ${3000 * MIB}\nfile ${900 * MIB}\nkernel ${40 * MIB}\nshmem ${72 * MIB}\n`,
    });
    const first = await f.waiting({ memoryMib: 3072 });
    await f.until(() => expect(sentThere(f, first.hold)).toBe("server"));
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("running"));
    // The computer's own reading now lacks those 3 GiB: 4,746 MiB of room, all of it free.
    f.own.usedMib = 6481 + 3072;
    await new Promise((done) => setTimeout(done, 500));
    const second = await f.waiting({ memoryMib: 4096, cwd: another(f, "second") });
    await f.until(() => expect(sentThere(f, second.hold)).toBe("server"));
    expect(f.github.opened).toEqual([]);
  });

  it("holds one run of a working copy there at a time; the next goes to GitHub", async () => {
    const f = await setup({ own: roomy });
    await f.waiting({ memoryMib: 2048 });
    await f.onGithub();
    await f.waiting({ argv: ["scripts/test.sh", "another"], memoryMib: 2048 });
    await f.until(() => expect(f.github.opened).toEqual([2]));
    expect(inUnit(f)).toHaveLength(1);
  });

  it.each(["yielded", "memory"])("goes to GitHub after it ended there as %s", async (ending) => {
    const f = await setup({ own: roomy });
    const { listed } = await f.waiting();
    await f.onGithub();
    const id = f.saved().runs[0].id as string;
    writeFileSync(join(f.remoteHome, ".cache/infinitary-runs", id, "exit"), ending);
    await f.until(() => expect(f.github.opened).toEqual([2]));
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("running"));
    writeFileSync(f.gate, "0");
    await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
    expect(await listed.ended).toBe(0);
    expect(listed.errors()).toContain("state: ran on GitHub and exited 0");
  });

  it("stops the command there when the task cancels its run", async () => {
    const f = await setup({ own: roomy });
    const { listed, hold } = await f.waiting();
    await f.onGithub();
    expect(f.remoteAlive()).toBe(true);
    await f.line.forTask(TASK).cancel(hold);
    await listed.ended;
    await f.until(() => expect(f.remoteAlive()).toBe(false));
  });
});

// INA-147: "a run declared able to leave cannot say it needs a computer with KVM, so when
// hdabba is busy an emulator run is sent to GitHub, which cannot run it."
// Rule: a run declared to need KVM is never sent to GitHub, whichever way it was declared and
// whatever stands in the way of the person's other computer. Every pair of the two is run.
// The stand-in for systemd-run answers whether that computer's user can open KVM.
describe("a declared run that needs KVM", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const LEAVE = ["--can-leave", "--bring", "out"];
  const declarations: [string, { flags: string[]; env?: Record<string, string> }][] = [
    ["by flags", { flags: [...LEAVE, "--needs-kvm"] }],
    [
      "by a script's variables",
      { flags: [], env: { INFINITARY_LOAD_LEAVE: "out", INFINITARY_LOAD_NEEDS_KVM: "1" } },
    ],
    ["by a variable beside the flags", { flags: LEAVE, env: { INFINITARY_LOAD_NEEDS_KVM: "1" } }],
    ["late, by id", { flags: [] }],
  ];
  const kvm = (f: Fixture) => write(f.remoteHome, { kvm: "" });
  const obstacles: [string, Setup, (f: Fixture) => void, string][] = [
    ["there is no other computer", {}, () => {}, "it needs KVM, which GitHub's machine"],
    ["the other is busy", { own: { ...roomy, busy: true } }, kvm, "it needs KVM, which GitHub's"],
    ["the other is full", { own: full }, kvm, "it needs KVM, which GitHub's machine"],
    ["the other has no KVM", { own: roomy }, () => {}, "server has no KVM its user can use"],
  ];
  const declare = async (f: Fixture, given: (typeof declarations)[number][1]) => {
    const run = await f.waiting(given);
    if (given.flags.length === 0 && !given.env)
      expect(await f.command(["leave", run.hold, "--bring", "out", "--needs-kvm"]).ended).toBe(0);
    return run;
  };

  it.each(
    declarations.flatMap(([how, given]) =>
      obstacles.map(([what, ...rest]) => [how, what, given, ...rest] as const),
    ),
  )(
    "declared %s waits here, saying why, when %s",
    async (_how, _what, given, options, prepare, why) => {
      const f = await setup(options);
      prepare(f);
      const { listed, free } = await declare(f, given);
      await f.until(() => expect(listed.errors()).toContain(why));
      // The next look, 2 minutes on, asks no more of GitHub than the first.
      f.clock.wall += 2 * 60_000;
      await f.until(() => {});
      expect(f.asked).toEqual([]);
      expect(f.github.opened).toEqual([]);
      await free();
      expect(await listed.ended).toBe(0);
      expect(listed.output()).toBe("ran here\n");
    },
  );

  it.each(declarations)(
    "declared %s goes to the other computer that has it",
    async (_how, given) => {
      const f = await setup({ own: roomy });
      kvm(f);
      const { listed } = await declare(f, given);
      await f.onGithub();
      writeFileSync(f.gate, "0");
      await f.until(() => expect(f.saved().runs[0]?.phase).toBe("done"));
      expect(await listed.ended).toBe(0);
      expect(listed.errors()).toContain("state: ran on server and exited 0");
      expect(f.github.opened).toEqual([]);
    },
  );

  it("does not go to GitHub after the other computer ran out of memory", async () => {
    const f = await setup({ own: roomy });
    kvm(f);
    const { listed } = await f.waiting({ flags: [...LEAVE, "--needs-kvm"] });
    await f.onGithub();
    const id = f.saved().runs[0].id as string;
    writeFileSync(join(f.remoteHome, ".cache/infinitary-runs", id, "exit"), "yielded");
    await f.until(() => expect(listed.errors()).toContain("server was running out of memory"));
    f.clock.wall += 2 * 60_000;
    await f.until(() => {});
    expect(f.asked).toEqual([]);
    expect(f.github.opened).toEqual([]);
  });

  it("comes back from a GitHub machine still being set up when it is declared late", async () => {
    const f = await setup();
    let started = () => {};
    f.github.starting = new Promise<void>((done) => {
      started = done;
    });
    const { listed, hold, free } = await f.waiting();
    await f.until(() => expect(f.github.opened).toEqual([2]));
    expect(await f.command(["leave", hold, "--bring", "out", "--needs-kvm"]).ended).toBe(0);
    started();
    f.clock.wall += 2 * 60_000;
    await f.until(() => expect(listed.errors()).toContain("it needs KVM"));
    expect(f.saved().runs).toEqual([]);
    expect(existsSync(join(f.dir, "remote.pid"))).toBe(false);
    await free();
    expect(await listed.ended).toBe(0);
    expect(listed.output()).toBe("ran here\n");
  });

  it("does not pick up a run GitHub took before a restart, when it was not declared", async () => {
    const f = await setup();
    const first = await f.waiting();
    await f.onGithub();
    f.restart();
    await f.line.forTask(TASK).cancel(first.hold);
    await first.listed.ended;
    const again = await f.waiting({ flags: [...LEAVE, "--needs-kvm"] });
    await f.until(() => expect(again.listed.errors()).toContain("it needs KVM"));
    await f.until(() => expect(f.remoteAlive()).toBe(false));
    expect(again.listed.errors()).not.toContain("state: github");
    expect(f.github.opened).toEqual([2]);
  });
});
