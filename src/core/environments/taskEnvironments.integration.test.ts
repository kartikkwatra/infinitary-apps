import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { join, relative, resolve } from "node:path";
import { text } from "node:stream/consumers";
import type { LoadDemand } from "@shared/load";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeHere,
  containersHere,
  freePort,
  gitRouteHere,
  RUNTIME_HERE,
} from "../../../tests/helpers/containersHere";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ContainerDriver } from "../../../worker-environments/drivers/container/driver.ts";
import { Questions, RUNTIMES } from "../../../worker-environments/drivers/container/runtimes.ts";
import { carryServices } from "../../../worker-environments/lib/carry.ts";
import { sweepHomeContainers } from "../homeMove/joinedContainers";
import { LoadLine } from "../placed/loadLine";
import { readProcesses } from "../placed/processResources";
import { computerEnvironments, endEveryContainer } from "./computerEnvironments";
import { inProcess } from "./containerDriver";
import { DriverHost } from "./driverHost";
import { gitCarrier } from "./gitCarrier";
import { RelayInside } from "./relayInside";
import { runtimeFactAmong } from "./runtimeFacts";
import { TaskEnvironments, type TaskEnvironmentsOptions } from "./taskEnvironments";

/**
 * A task's container from open to close (INF-18976: every crew command enters
 * it, git crosses with no key inside, its size is counted once, and a close
 * destroys only its own). The driver is the real one over a runtime kept in
 * memory, and its exec face runs each command on this computer, so inside
 * and outside are one place here; the kit and the container journey hold the
 * rest against real runtimes.
 */

let root: string;
let here: ReturnType<typeof containersHere>;
let computer: typeof here.computer;
let endpoint: Server;
let asked: { authorization: string | undefined; url: string | undefined }[];
let port: number;
let opened: TaskEnvironments[];

beforeEach(async () => {
  root = realpathSync(scratchDir("task-environments-"));
  here = containersHere(root);
  computer = here.computer;
  opened = [];
  asked = [];
  // Its own answer is what it was sent, as a push's pack goes up and a fetch's comes down.
  endpoint = createServer((incoming, outgoing) => {
    asked.push({ authorization: incoming.headers.authorization, url: incoming.url });
    incoming.pipe(outgoing);
  });
  await new Promise<void>((done) => endpoint.listen(0, "127.0.0.1", done));
  port = (endpoint.address() as AddressInfo).port;
  writeFileSync(join(root, "key"), "the-tasks-key\n");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  endpoint.closeAllConnections();
  await closeHere(opened);
  await new Promise((done) => endpoint.close(done));
});

const RUNTIME = RUNTIME_HERE;

/** Whether a program runs: a zombie has ended, and only waits for its parent to read it. */
function alive(pid: number): boolean {
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
}

const hostOf = (stateDir: string, owner: string) => here.hostOf(stateDir, owner);

function environments(more: Partial<TaskEnvironmentsOptions> = {}): TaskEnvironments {
  const made = new TaskEnvironments({ ...here.options, ...more });
  opened.push(made);
  return made;
}

/** A task with its folders, one of them named as a person's folder can be. */
function task(taskId: string) {
  const taskFolder = join(root, taskId);
  const cwd = join(taskFolder, "working copy");
  const temp = join(taskFolder, "it's temporary");
  for (const folder of [cwd, temp]) mkdirSync(folder, { recursive: true });
  return { taskId, runtime: RUNTIME, cwd, folders: [temp] };
}

async function run(
  enter: string,
  command: string,
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ code: number | null; out: string; errors: string }> {
  const child = spawn(enter, ["-c", command], {
    cwd,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", ...env },
  });
  const code = new Promise<number | null>((done) => child.once("close", done));
  const [out, errors] = await Promise.all([text(child.stdout), text(child.stderr)]);
  return { code: await code, out, errors };
}

/** Whether git's relay listens, as a command inside would find. */
function relayAnswers(at: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(at, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

describe.skipIf(process.platform === "win32")("a task's container", () => {
  let relayPort: number;

  beforeEach(async () => {
    relayPort = await freePort();
    gitRouteHere(relayPort, join(root, "key"));
  });

  it("runs a command where its shell stood, with its words, output and exit code unchanged", async () => {
    const one = task("t1");
    const { enter } = await environments().open(one);
    const command = `pwd; printf '%s\n' "it's" 'a "quoted" $HOME'; echo oops >&2; exit 7`;
    const { code, out, errors } = await run(enter, command, one.folders[0] as string);
    expect(out).toBe(`${one.folders[0]}\nit's\na "quoted" $HOME\n`);
    expect(errors).toBe("oops\n");
    expect(code).toBe(7);
  });

  // INF-18983: a protected run starts inside, "and never starts it on the computer instead".
  it("starts the app's own program with a value no command line holds, or nothing at all where the environment is not open", async () => {
    const one = task("t1");
    const { taskId } = one;
    const tasks = environments({ runsInside: (id) => id === taskId });
    await expect(tasks.insideOf(taskId)).rejects.toThrow("gone");
    expect(await tasks.insideOf("in-a-working-copy")).toBeUndefined();
    await tasks.open(one);
    const inside = await tasks.insideOf(taskId);
    expect(inside).toEqual({ name: "Docker", exec: expect.any(Function) });
    const run = await inside?.exec(["/bin/sh", "-c", 'printf %s "$KEY"'], {
      KEY: "an invented value",
    });
    expect(await text(run?.child.stdout as NodeJS.ReadableStream)).toBe("an invented value");
    expect(run?.child.spawnargs.join(" ")).not.toContain("an invented value");
  });

  it("lets the commit's name and git's settings cross, and never the app's channel, a key or a sign-in", async () => {
    const one = task("t1");
    const { enter } = await environments().open(one);
    await run(enter, "true", one.cwd, {
      GIT_AUTHOR_NAME: "A Person",
      INFINITARY_AXI_ADDRESS: "127.0.0.1:1",
      INFINITARY_AXI_KEY: "/somewhere",
      INFINITARY_GIT_KEY: join(root, "key"),
      ANTHROPIC_API_KEY: "a sign-in",
    });
    const lines = readFileSync(join(root, "state", `${RUNTIME}.crossed`), "utf8")
      .trim()
      .split("\n");
    const crossed = (lines.at(-1) ?? "").trim().split(" ").sort();
    expect(crossed).toEqual(["GIT_AUTHOR_NAME", "GIT_CONFIG_PARAMETERS", "GIT_TERMINAL_PROMPT"]);
    const { out } = await run(enter, "git config --get-regexp 'url|credential'", one.cwd);
    const routed = `url.http://127.0.0.1:${relayPort}/forge/github.com/.insteadof`;
    expect(out.trim().split("\n")).toEqual([
      `${routed} https://github.com/`,
      `${routed} http://github.com/`,
      `${routed} https://www.github.com/`,
      `${routed} http://www.github.com/`,
    ]);
  });

  it("is found again after the app restarts, and is replaced once it has gone", async () => {
    const one = task("t1");
    const before = environments();
    await before.open(one);
    const [first] = [...computer.containers.keys()];
    before.dispose();
    await environments().open(one);
    expect([...computer.containers.keys()]).toEqual([first]);

    computer.containers.clear();
    const { enter } = await environments().open(one);
    const [second] = [...computer.containers.keys()];
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((await run(enter, "echo inside", one.cwd)).out).toBe("inside\n");
  });

  it("goes with its task's close, which leaves every other task's and program's container", async () => {
    const mine = task("t1");
    const other = task("t2");
    const here = environments();
    await here.open(mine);
    const [gone] = [...computer.containers.keys()];
    await here.open(other);
    const theirs = new ContainerDriver(computer.runtime("another program"), computer.ledger());
    await theirs.create("t1", {
      base: { image: "debian:12" },
      network: { egress: "open" },
      workspace: { mode: "inside", path: "/work" },
      labels: { owner: "another program" },
    });
    const kept = [...computer.containers.keys()].filter((name) => name !== gone);

    await here.close("t1");

    expect([...computer.containers.keys()]).toEqual(kept);
    expect(here.enterOf("t1")).toBeUndefined();
    expect(here.enterOf("t2")).toBeDefined();
  });

  // The review of INF-18976: "it never falls back" holds for what the app starts itself, too.
  it("gives a command no shell on this computer while its container is not open", async () => {
    const one = task("t1");
    const here = environments({ runsInside: (taskId) => taskId === "t1" });
    const notHere = "This task's container or virtual machine is gone";
    expect(() => here.enterOf("t1")).toThrow(notHere);
    const { enter } = await here.open(one);
    expect(here.enterOf("t1")).toBe(enter);
    await here.close("t1");
    expect(() => here.enterOf("t1")).toThrow(notHere);

    // This computer's own port answers, which must not count for the container's.
    const loopback = await here.loopback("t1");
    expect(await loopback?.probe("127.0.0.1", port)).toBe("unknown");
    expect(here.enterOf("t2")).toBeUndefined();
    expect(await here.loopback("t2")).toBeUndefined();
  });

  it("is destroyed at the next start when its close could not reach the runtime", async () => {
    await environments().open(task("closed"));
    await environments().open(task("open"));
    const [left, stays] = [...computer.containers.keys()];
    // The real driver's record of its containers, which this one keeps in memory.
    mkdirSync(join(root, "state", RUNTIME));
    // The test's own computer has no Docker program, which the facts look for first.
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", RUNTIME), "");
    chmodSync(join(root, "bin", RUNTIME), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${join(root, "bin")}:${path}`;
    try {
      await environments().sweep((taskId) => taskId === "open");
    } finally {
      process.env.PATH = path;
    }
    expect(left).toBeDefined();
    expect([...computer.containers.keys()]).toEqual([stays]);
  });

  // INF-18976's check run: Podman's answer left a store in a fresh home folder at every start.
  it("asks no runtime at a start on a computer whose tasks have used none", async () => {
    const asked: string[] = [];
    const here = environments({
      hostOf: (runtime) => {
        asked.push(runtime);
        throw new Error("no runtime was used");
      },
    });
    mkdirSync(join(root, "bin"));
    for (const runtime of ["docker", "podman", "container"])
      writeFileSync(join(root, "bin", runtime), "", { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${join(root, "bin")}:${path}`;
    try {
      await here.sweep(() => false);
    } finally {
      process.env.PATH = path;
    }
    expect(asked).toEqual([]);
  });

  it("holds its size in the line once, from before it starts until its close", async () => {
    const one = task("t1");
    mkdirSync(join(one.cwd, ".devcontainer"));
    writeFileSync(
      join(one.cwd, ".devcontainer/devcontainer.json"),
      `{
        // The file's own comments, and a trailing comma, are allowed.
        "image": "mcr.example.com/base:1", /* "image": "no" */
        "hostRequirements": { "cpus": 3, "memory": "6gb", },
      }`,
    );
    const claims: { pid: number; demand: LoadDemand; containers: number }[] = [];
    let admit = () => {};
    const admitted = new Promise<void>((done) => {
      admit = done;
    });
    const here = environments({
      load: () => ({
        claim: async ({ pid, demand }) => {
          claims.push({ pid, demand, containers: computer.containers.size });
          await admitted;
          return { id: "h", taskId: "t1", pid, demand, state: "running", ahead: 0 } as never;
        },
      }),
    });
    const opening = here.open(one);
    await expect.poll(() => claims.length).toBe(1);
    expect(claims[0]).toMatchObject({
      demand: { cpu: 3, memoryBytes: 6 * 2 ** 30 },
      containers: 0,
    });
    // The line keeps a hold for a living group whose leader asked.
    const holder = async () => (await readProcesses())?.find((row) => row.pid === claims[0]?.pid);
    expect((await holder())?.group).toBe(claims[0]?.pid);
    admit();
    const { enter } = await opening;
    await run(enter, "true", one.cwd);
    await run(enter, "true", one.cwd);
    expect(claims).toHaveLength(1);
    expect([...computer.containers.values()][0]?.image).toBe("mcr.example.com/base:1");
    await here.close("t1");
    await expect.poll(holder).toBeUndefined();
  });

  // INF-18976 asks that the client's record of its working folder keeps working; the client
  // names its scratch folder by its real path, as on a Mac whose temporary folder is a link.
  it("shares a folder behind a link at both of its paths", async () => {
    const linked = join(root, "linked");
    symlinkSync(root, linked);
    const { cwd, folders, ...rest } = task("t1");
    const through = (folder: string) => join(linked, relative(root, folder));
    const temp = folders[0] as string;
    await environments().open({ ...rest, cwd: through(cwd), folders: [through(temp)] });
    const [made] = computer.containers.values();
    expect(made?.mounts).toEqual([
      { path: through(cwd), source: through(cwd) },
      { path: through(temp), source: through(temp) },
      { path: cwd, source: through(cwd) },
      { path: temp, source: through(temp) },
    ]);
  });

  // INF-18976's goal: a container's size is counted "once, at its start". The line admits only
  // against a fresh reading, so the container's own wait asks for one: before its start, no
  // crew work is there for the computer to read for.
  it("gets its room on a computer nothing else is reading", async () => {
    const line = new LoadLine({ stateFile: join(root, "holds.json") });
    let readings = 0;
    try {
      symlinkSync(join(root, "scripts"), join(root, "worker-environments"));
      const here = computerEnvironments({
        dataDir: join(root, "app"),
        resourcesDir: root,
        folderOf: (taskId) => join(root, taskId),
        runsInside: () => true,
        load: line,
        sample: async () => {
          readings += 1;
          line.observe({ ...QUIET, sequence: readings }, await readProcesses());
        },
        log: () => {},
        hostOf: hostOf(join(root, "app/environments"), "this-app"),
      });
      opened.push(here);
      const { enter } = await here.open(task("t1"));
      expect(line.snapshot().runs).toMatchObject([
        { taskId: "t1", state: "running", container: true },
      ]);
      expect((await run(enter, "echo inside", root)).out).toBe("inside\n");
      // Later openings use the reading the line still has.
      await here.open(task("t2"));
      expect(readings).toBe(1);
    } finally {
      line.dispose();
    }
  });

  it("never starts for a task that closes while it waits for room", async () => {
    const one = task("t1");
    const here = environments({
      load: () => ({
        claim: (_claim, hold) =>
          new Promise((done) => {
            hold?.signal?.addEventListener("abort", () => done({ state: "waiting" } as never));
          }),
      }),
    });
    const opening = expect(here.open(one)).rejects.toThrow();
    await here.close("t1");
    await opening;
    expect(computer.events).toEqual([]);
  });

  it("refuses a runtime that does not answer, and runs the task nowhere else", async () => {
    const one = task("t1");
    const here = environments({
      hostOf: () => {
        const lost = new ContainerDriver(
          { ...computer.runtime("app"), host: () => Promise.reject(new Error("no engine")) },
          computer.ledger(),
        );
        return new DriverHost({
          driver: { command: "/bin/false", args: [] },
          owner: "this-app",
          connect: () => inProcess(lost),
        });
      },
    });
    await expect(here.open(one)).rejects.toThrow("no engine");
    expect(here.enterOf("t1")).toBeUndefined();
    expect(existsSync(join(root, "state", "enter", "t1"))).toBe(false);
    expect(await relayAnswers(relayPort)).toBe(false);
  });
});

/** A quiet 14-processor Mac's reading, as `loadLine.test.ts` records one. */
const QUIET = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 0.9 },
  memory: {
    totalBytes: 24 * 1024 ** 3,
    freeBytes: 16 * 1024 ** 3,
    availableBytes: 16 * 1024 ** 3,
    memoryPressure: "normal",
  },
} as const;

describe.skipIf(process.platform === "win32")("a question to a runtime at quit", () => {
  // One answer for both runtimes' info, one container for `ps`, and an inspect of one the app did not make.
  const ANSWERS = {
    info: '{"OSType":"linux","Architecture":"arm64","NCPU":4,"MemTotal":8589934592,"host":{"arch":"arm64","cpus":4,"memTotal":8589934592,"cgroupControllers":[]}}',
    ps: "4c01db0b339c",
    inspect:
      '[{"Id":"4c01db0b339c","Config":{"Labels":{}},"State":{"Running":true,"StartedAt":"2026-12-27T08:00:00Z"}}]',
  };
  // As podman does for its version: a stand-in starts another program and waits for it before it
  // answers. The first `answered` questions, over every runtime, it answers at once.
  const standIn = (runtime: "docker" | "podman", answered = 0) => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    for (const [question, answer] of Object.entries(ANSWERS))
      writeFileSync(join(bin, `${question}.txt`), answer);
    const script = `#!/bin/sh
echo "${runtime} $1" >>"${join(root, "asked")}"
[ "$(wc -l <"${join(root, "asked")}")" -le ${answered} ] && exec cat "${bin}/$1.txt"
sleep 60 &
echo "$$ $!" >>"${join(root, "pids")}"
wait
`;
    writeFileSync(join(bin, runtime), script);
    chmodSync(join(bin, runtime), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  };
  const asked = () => readFileSync(join(root, "asked"), "utf8").trim().split("\n");
  const running = () =>
    existsSync(join(root, "pids"))
      ? readFileSync(join(root, "pids"), "utf8")
          .split(/\s+/)
          .filter((pid) => pid && alive(Number(pid)))
      : [];
  // The stand-ins never answer, so Podman's time to finish only slows each case.
  const profile = (dataDir: string, questions = new Questions(200)) =>
    computerEnvironments({
      dataDir,
      resourcesDir: root,
      folderOf: (taskId) => join(dataDir, taskId),
      runsInside: () => true,
      log: () => {},
      questions,
    });
  /** The driver's record of a runtime, which says containers were made in it here. */
  const used = (dataDir: string, ...runtimes: string[]) => {
    for (const runtime of runtimes)
      mkdirSync(join(dataDir, "environments", runtime), { recursive: true });
  };
  afterEach(() => {
    for (const pid of running()) process.kill(Number(pid), "SIGKILL");
  });

  // Batch check run 52226029920: the app quit and left `podman info`, and the `dpkg-query` it had
  // started, running.
  it("ends the runtime's program and what that started, on every way it is asked", async () => {
    standIn("podman");
    const own = profile(join(root, "data"));
    // Settings on the home asks through the containers; a work computer asks beside them.
    const facts = [own.fact("podman"), runtimeFactAmong(own.questions)("podman")];
    await vi.waitFor(() => expect(running()).toHaveLength(4), { timeout: 10_000 });
    await own.dispose();
    expect(running()).toEqual([]);
    expect((await Promise.all(facts)).map(({ state }) => state)).toEqual(["stopped", "stopped"]);
  }, 20_000);

  // Batch check run 52390354128: real Podman, killed while it tested its new store, left a folder
  // in the home that a plain delete could not remove. Podman takes that folder away itself.
  it.runIf(process.platform === "linux")(
    "lets podman take away what it made to test its store before the quit settles",
    async () => {
      standIn("podman");
      const trial = join(root, "overlay-compat");
      const script = `#!/bin/sh
mkdir -p "${trial}/work" && chmod 000 "${trial}/work"
sleep 1
chmod 700 "${trial}/work" && rm -r "${trial}"
exec cat "${join(root, "bin", "info.txt")}"
`;
      writeFileSync(join(root, "bin", "podman"), script);
      const own = profile(join(root, "data"), new Questions());
      const fact = own.fact("podman");
      await vi.waitFor(() => expect(existsSync(trial)).toBe(true), { timeout: 10_000 });
      await own.dispose();
      expect(existsSync(trial)).toBe(false);
      expect((await fact).state).toBe("stopped");
    },
    20_000,
  );

  // A question ended at quit reads as a runtime that stopped, which would send the sweep on to the
  // next one, and then to the containers of the work service this home took over.
  const SWEEP = ["docker", "podman", "podman"].flatMap((runtime) =>
    ["info", "info", "ps", "inspect"].map((question) => `${runtime} ${question}`),
  );
  it.each(SWEEP.map((question, at) => ({ question, at })))(
    "leaves none running and starts none when the start's sweep is cut at question $at, $question",
    async ({ at }) => {
      standIn("docker", at);
      standIn("podman", at);
      const homeData = join(root, "data");
      used(homeData, "docker", "podman");
      used(join(homeData, "work"), "podman");
      const own = profile(homeData);
      const swept = sweepHomeContainers({
        environments: own,
        tasks: { get: () => undefined },
        homeData,
      });
      await vi.waitFor(() => expect(running()).toHaveLength(2), { timeout: 10_000 });
      // Before the sweep is awaited: a question left running holds the sweep until it ends by itself.
      await own.dispose();
      expect(running()).toEqual([]);
      await swept;
      expect((await runtimeFactAmong(own.questions)("podman")).state).toBe("stopped");
      expect(asked()).toEqual(SWEEP.slice(0, at + 1));
    },
    20_000,
  );

  // docs/worker-environments.md: a task's container is found again after a restart. A question the
  // quit ends while one is opened again says nothing of the container.
  it.each([0, 1])(
    "leaves a task's container alone when the quit cuts question %i of its opening again",
    async (at) => {
      gitRouteHere(await freePort(), join(root, "key"));
      const one = task("t1");
      const before = environments();
      await before.open(one);
      await before.dispose();
      const kept = [...computer.containers.keys()];
      expect(kept).toHaveLength(1);

      standIn("docker", at);
      const questions = new Questions(200);
      const docker = RUNTIMES.docker(() => process.env, questions);
      const runtime = Object.assign(computer.runtime("app"), { host: () => docker.host() });
      const again = environments({
        questions,
        hostOf: () =>
          new DriverHost({
            driver: { command: "/bin/sh", args: [] },
            owner: here.options.owner,
            connect: () => inProcess(new ContainerDriver(runtime, computer.ledger())),
          }),
      });
      const reopened = again.open(one).then(
        () => "opened",
        (error: Error) => error.message,
      );
      await vi.waitFor(() => expect(running()).toHaveLength(2), { timeout: 10_000 });
      await again.dispose();
      expect(await reopened).toContain("have ended");
      expect([...computer.containers.keys()]).toEqual(kept);
      // What the driver says of itself, then the opening's own question.
      expect(asked()).toEqual(["docker info", "docker info"].slice(0, at + 1));
    },
    20_000,
  );

  // A computer removed from its first mate clears its containers after its own work has stopped.
  it("still asks for a profile's last containers after that profile's quit", async () => {
    standIn("podman", 4);
    const dataDir = join(root, "data");
    used(dataDir, "podman");
    profile(dataDir).dispose();
    expect(await endEveryContainer({ dataDir, log: () => {} })).toBe(true);
    expect(asked()).toEqual(["podman info", "podman info", "podman ps", "podman inspect"]);
  }, 20_000);
});

describe.skipIf(process.platform === "win32")("a container's git", () => {
  it("reaches the endpoint with the task's key added outside, whatever a command inside sends", async () => {
    const relayPort = await freePort();
    const inside = new RelayInside(resolve("worker-environments/helpers"));
    const [program = "", ...args] = await inside.carry("git", relayPort);
    const relay = spawn(program, args, {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, TMPDIR: root },
    });
    const ended = new Promise((done) => relay.once("close", done));
    const carrier = gitCarrier({ port, keyFile: join(root, "key") });
    const carried = carryServices(
      { output: relay.stdout, input: relay.stdin },
      { git: carrier.connect },
    );
    try {
      await expect.poll(() => relayAnswers(relayPort)).toBe(true);
      // Every remainder of three, which is where base64 pads, and more than one frame.
      const packs = [1, 2, 3, 500_000, 500_001].map((size) => randomBytes(size));
      const answers = await Promise.all(
        packs.map(async (pack, n) => {
          const response = await fetch(`http://127.0.0.1:${relayPort}/forge/${n}`, {
            method: "POST",
            headers: { authorization: "Basic someone-else" },
            body: pack,
          });
          return Buffer.from(await response.arrayBuffer());
        }),
      );
      for (const [n, pack] of packs.entries()) expect(answers[n]?.equals(pack)).toBe(true);
      const key = `Basic ${Buffer.from("infinitary:the-tasks-key").toString("base64")}`;
      expect(asked.map(({ authorization }) => authorization)).toEqual(packs.map(() => key));
    } finally {
      carrier.close();
      relay.kill();
      await ended;
      await carried;
    }
  });
});
