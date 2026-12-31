import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { buffer, text } from "node:stream/consumers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { Agent37 } from "../../worker-environments/drivers/cloud/agent37.ts";
import { Boat } from "../../worker-environments/drivers/cloud/boat.ts";
import { CloudDriver, type Running } from "../../worker-environments/drivers/cloud/driver.ts";
import { E2b } from "../../worker-environments/drivers/cloud/e2b.ts";
import { ExecGate } from "../../worker-environments/drivers/cloud/gate.ts";
import {
  keepLeaseInside,
  runInside,
  startInside,
} from "../../worker-environments/drivers/cloud/inside.ts";
import type { Provider } from "../../worker-environments/drivers/cloud/provider.ts";
import { LostOrOwn, Ssh, type SshAddress } from "../../worker-environments/drivers/cloud/ssh.ts";
import { providerFailed } from "../../worker-environments/lib/protocol.ts";
import { scratchDir } from "../helpers/scratchDirs";
import { CloudStandIn, KEY } from "./cloudStandIn";
import { MemoryCloud } from "./memoryCloud";

/**
 * Intent: "E2B uses its own process stream. boat.dev and Agent37 use SSH for
 * live input" (INF-18980) on the standard's exec face
 * (worker-environments/README.md, "The exec face"): the way from a process
 * here to a command at a provider, whose far end these tests hold.
 */

const over: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of over.splice(0).reverse()) await end();
});

type Inside = {
  id: string;
  words: readonly string[];
  values: Readonly<Record<string, string>>;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  stopped: boolean;
  end(code: number | Error): void;
};

/** The exec face, and the command as the machine would see it once it runs there. */
async function face(refusal?: Error) {
  let arrived = (_: Inside) => {};
  const inside = new Promise<Inside>((resolve) => {
    arrived = resolve;
  });
  const exec: CloudDriver["exec"] = async (id, words, values = {}) => {
    if (refusal) throw refusal;
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    let end: Inside["end"] = () => {};
    const ended = new Promise<number>((resolve, reject) => {
      end = (code) => {
        stdout.end();
        stderr.end();
        if (typeof code === "number") resolve(code);
        else reject(code);
      };
    });
    ended.catch(() => {});
    const one: Inside = { id, words, values, stdin, stdout, stderr, stopped: false, end };
    arrived(one);
    const stop = async () => {
      one.stopped = true;
      end(143);
    };
    return { stdin, stdout, stderr, ended, drop: () => {}, stop } satisfies Running;
  };
  const gate = new ExecGate({ exec } as CloudDriver);
  over.push(() => gate.close());
  await gate.open();
  const socket = gate.path;
  const run = (args: string[], env: Record<string, string> = {}): ChildProcess => {
    const script = resolve("worker-environments/drivers/cloud/exec.sh");
    const child = spawn("/bin/sh", [script, socket, "exec", ...args], {
      env: { PATH: "/usr/bin:/bin", ...env },
    });
    over.push(() => child.kill("SIGKILL"));
    return child;
  };
  return { run, inside };
}

const codeOf = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => child.once("close", resolve));
const chunk = (from: NodeJS.ReadableStream) =>
  new Promise<string>((resolve) => from.once("data", (data) => resolve(String(data))));

describe.skipIf(process.platform === "win32")("the cloud driver's exec", () => {
  it("hands on every word and value as given, both outputs apart, and the command's own code", async () => {
    const { run, inside } = await face();
    const words = ["printf", "", "two words", "line\nline", "$HOME `x` '\"", "é"];
    const given = { user: "a b", tag: "line\nline\n", code: "", API_KEY: "s3cret=$x", words: "w" };
    const names = Object.keys(given).flatMap((name) => ["--env", name]);
    const child = run([...names, "an-environment", "--", ...words], given);
    const [out, err, code] = [
      text(child.stdout as NodeJS.ReadableStream as never),
      text(child.stderr as NodeJS.ReadableStream as never),
      codeOf(child),
    ];
    const command = await inside;
    expect(command).toMatchObject({ id: "an-environment", words, values: given });
    command.stdout.write("out");
    command.stderr.write("err");
    command.end(7);
    expect([await out, await err, await code]).toEqual(["out", "err", 7]);
  });

  // Found by the screens' journey on a Mac: under a long temporary folder the socket had no room, so Remove failed and no command could run.
  it("runs a command where the computer's temporary folder has a long path", async () => {
    vi.stubEnv("TMPDIR", scratchDir(`${"long-".repeat(20)}-`));
    over.push(() => vi.unstubAllEnvs());
    const { run, inside } = await face();
    const code = codeOf(run(["an-environment", "--", "true"]));
    (await inside).end(7);
    expect(await code).toBe(7);
  });

  it("carries a line each way while both the command and its input stay open", async () => {
    const { run, inside } = await face();
    const child = run(["an-environment", "--", "cat"]);
    const command = await inside;
    child.stdin?.write("a question\n");
    expect(await chunk(command.stdin)).toBe("a question\n");
    command.stdout.write("an answer\n");
    expect(await chunk(child.stdout as NodeJS.ReadableStream)).toBe("an answer\n");
    const code = codeOf(child);
    command.end(0);
    expect(await code).toBe(0);
  });

  it("ends the command at the provider when it is told to end", async () => {
    const { run, inside } = await face();
    const child = run(["an-environment", "--", "sleep", "60"]);
    const command = await inside;
    command.stdout.write("started");
    await chunk(child.stdout as NodeJS.ReadableStream);
    const code = codeOf(child);
    child.kill("SIGTERM");
    expect(await code).toBe(143);
    expect(command.stopped).toBe(true);
  });

  it("tells a command that never started, and one whose machine went away, as a failure and not as its code", async () => {
    const failure = { kind: "provider", message: "the environment has stopped", retry: false };
    const lost = providerFailed(failure.message, failure.retry);
    const file = join(scratchDir("exec-face-"), "failure");

    const never = await face(lost);
    expect(await codeOf(never.run(["--failure-file", file, "gone", "--", "true"]))).toBe(125);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(failure);

    const cut = await face();
    const code = codeOf(cut.run(["--failure-file", `${file}-2`, "an-environment", "--", "true"]));
    (await cut.inside).end(lost);
    expect(await code).toBe(125);
    expect(JSON.parse(readFileSync(`${file}-2`, "utf8"))).toEqual(failure);
  });
});

it("reaches an Agent37 machine's SSH server with the key on the connection alone", async () => {
  const seen: (string | undefined)[] = [];
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  over.push(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (way, request) => {
    seen.push(`${request.url} ${request.headers["x-agent37-key"]}`);
    // As a real SSH server does, it speaks first, in binary, and waits for no message to be whole.
    way.send(Buffer.from("SSH-2.0-far\r\n"));
    way.on("message", (data: Buffer) => way.send(Buffer.concat([Buffer.from([0, 255]), data])));
  });
  let met: Buffer | undefined;
  class Client extends Ssh {
    override async open(_machine: string, address: SshAddress): Promise<never> {
      const socket = connect(address.port, address.host);
      over.push(() => socket.destroy());
      const parts: Buffer[] = [];
      met = await new Promise<Buffer>((resolve) => {
        socket.on("data", (data) => {
          if (parts.length === 0) socket.write(Buffer.from([1, 128]));
          parts.push(data);
          const all = Buffer.concat(parts);
          if (all.length >= 17) resolve(all);
        });
      });
      throw new Error("seen");
    }
  }
  const address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent37 = new Agent37(
    (use) => use("the-key"),
    new Client(scratchDir("agent37-"), () => ({})),
    { machine: (handle) => `${address}/${handle}` },
  );
  over.push(() => agent37.forget("m1"));
  await expect(agent37.open("m1", "true")).rejects.toThrow("seen");
  expect(seen).toEqual(["/m1 the-key"]);
  expect(met).toEqual(
    Buffer.concat([Buffer.from("SSH-2.0-far\r\n"), Buffer.from([0, 255, 1, 128])]),
  );
});

// Found in the kit: a command after a sleep went over the connection from before it, and was lost.
it("reaches an Agent37 machine that woke over a new connection, never the one from before its sleep", async () => {
  const api = createServer((_request, response) => response.end("{}"));
  const machine = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  over.push(
    () => machine.close(),
    () => api.close(),
  );
  await Promise.all([
    new Promise((resolve) => machine.once("listening", resolve)),
    new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve)),
  ]);
  machine.on("connection", (way) => way.send("hello"));
  const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
  const ways: Socket[] = [];
  class Client extends Ssh {
    override async open(_machine: string, { host, port }: SshAddress): Promise<never> {
      const socket = connect(port, host);
      over.push(() => socket.destroy());
      ways.push(socket);
      expect(await chunk(socket)).toBe("hello");
      throw new Error("seen");
    }
  }
  const agent37 = new Agent37(
    (use) => use("the-key"),
    new Client(scratchDir("agent37-"), () => ({})),
    {
      api: `http://127.0.0.1:${portOf(api)}`,
      machine: () => `ws://127.0.0.1:${portOf(machine)}`,
    },
  );
  over.push(() => agent37.forget("m1"));
  await expect(agent37.open("m1", "true")).rejects.toThrow("seen");
  const before = ways[0] as Socket;
  const ended = new Promise((resolve) => before.once("close", () => resolve("ended")));
  await agent37.start("m1");
  expect(await ended).toBe("ended");
  await expect(agent37.open("m1", "true")).rejects.toThrow("seen");
});

it("runs no program on this computer that a provider's address for a machine names", async () => {
  // A bug found reading the driver: a host that starts with a dash was an option of `ssh`'s.
  const folder = scratchDir("ssh-address-");
  const ran = join(folder, "ran");
  const ssh = new Ssh(join(folder, "state"), () => ({ PATH: process.env.PATH }));
  const open = (machine: string, host: string) =>
    ssh
      .open(machine, { host, port: 9, user: "user", hostKey: "ssh-ed25519 AAAA" }, "true")
      .then(({ ended }) => ended);
  await expect(open("m1", `-oProxyCommand=touch ${ran}`)).rejects.toThrow(
    "the provider gave an address that is none",
  );
  await expect(open("x/../../ran", "127.0.0.1")).rejects.toThrow(
    "the provider gave an address that is none",
  );
  expect(existsSync(ran)).toBe(false);
});

// A bug the live check at boat.dev and Agent37 found: a short command's whole output was gone on a busy computer.
it.skipIf(process.platform === "win32")(
  "keeps what a command over SSH wrote for a caller that reads it after the command ended",
  async () => {
    const folder = scratchDir("ssh-late-");
    const far = ["#!/bin/sh", "echo out", "echo err >&2", "exit 7", ""];
    writeFileSync(join(folder, "ssh"), far.join("\n"), { mode: 0o755 });
    const ssh = new Ssh(join(folder, "state"), () => ({ PATH: `${folder}:${process.env.PATH}` }));
    const address = { host: "127.0.0.1", port: 9, user: "user", hostKey: "ssh-ed25519 AAAA" };
    const { stdout, stderr, ended } = await ssh.open("m1", address, "true");
    expect(await ended).toBe(7);
    expect([await text(stdout), await text(stderr)]).toEqual(["out\n", "err\n"]);
  },
);

/** A machine that is this computer, reached as `ssh` would: 255 is a lost connection or the command's own. */
function here(turned: (script: string) => string = (script) => script, env = process.env) {
  const children: ChildProcess[] = [];
  const open: Provider["open"] = async (_handle, script) => {
    // Its own group, as a session has at the other end.
    const child = spawn("/bin/sh", ["-c", script], { detached: true, env });
    children.push(child);
    over.push(() => child.kill("SIGKILL"));
    child.stdin.on("error", () => {});
    const ended = new Promise<number>((resolve, reject) => {
      child.once("close", (code) => (code === 255 ? reject(new LostOrOwn()) : resolve(code ?? -1)));
    });
    ended.catch(() => {});
    const stdin = new PassThrough();
    let line = "";
    // The first line is the script, and the rest its input.
    stdin.on("data", (data: Buffer) => {
      if (line.endsWith("\n")) return void child.stdin.write(data);
      line += data;
      if (!line.endsWith("\n")) return;
      const given = turned(Buffer.from(line, "base64").toString());
      child.stdin.write(`${Buffer.from(given).toString("base64")}\n`);
    });
    stdin.on("end", () => child.stdin.end());
    const { stdout, stderr } = child;
    return { stdin, stdout, stderr, ended, drop: () => void child.kill("SIGKILL") };
  };
  return { provider: { open } as Provider, children };
}

/** `here` for a machine that keeps its lease inside, whose files and processes are a folder's. */
function keeping() {
  const root = scratchDir("lease-inside-");
  const [file, bin, noted] = [join(root, "lease"), join(root, "bin"), join(root, "keeper")];
  mkdirSync(bin);
  // The keeper shows its variables too, so that a renewal finds it and starts no other.
  const setsid = [
    "#!/bin/sh",
    `mkdir -p '${root}'/proc/$$`,
    `echo "WORKENV_KEEPER=$WORKENV_KEEPER" >'${root}'/proc/$$/environ`,
    `echo $$ >>'${noted}'`,
    'exec "$@"',
    "",
  ];
  writeFileSync(join(bin, "setsid"), setsid.join("\n"), { mode: 0o755 });
  const keepers = () =>
    existsSync(noted) ? readFileSync(noted, "utf8").trim().split("\n").map(Number) : [];
  over.push(async () => {
    for (const keeper of keepers()) {
      process.kill(keeper, "SIGKILL");
      await vi.waitFor(() => expect(() => process.kill(keeper, 0)).toThrow("ESRCH"), 10_000);
    }
  });
  const { provider } = here(
    (script) =>
      script
        .replaceAll("/tmp/.workenv-lease", file)
        .replaceAll("/proc/[", `${root}/proc/[`)
        .replaceAll("#/proc/", `#${root}/proc/`)
        .replaceAll("/etc/hosts", join(root, "hosts")),
    { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  );
  return { root, file, keepers, provider };
}

describe.skipIf(process.platform === "win32")("a command inside a machine", () => {
  // Found in review: setup steps and the first command read a lost connection as "ended with 255".
  it("gives the command's own code, 255 among them, and tells a lost connection as the provider's failure", async () => {
    const { provider } = here();
    const run = (script: string) =>
      runInside(provider, "m1", { words: ["/bin/sh", "-c", script], mark: "ab12" });
    expect((await run("exit 255")).code).toBe(255);
    expect((await run("exit 7")).code).toBe(7);
    // It ends its whole group, and not the shell that tells its code.
    expect((await run("kill 0; sleep 5")).code).toBe(143);

    const cut = here();
    const command = { words: ["sleep", "60"], mark: "ab12" };
    const stream = await startInside(
      {
        open: async (handle: string, script: string) => {
          const one = await cut.provider.open(handle, script);
          return { ...one, ended: cut.children.length > 1 ? one.ended : lost };
        },
      } as Provider,
      "m1",
      command,
    );
    await expect(stream.ended).rejects.toMatchObject({
      failure: { kind: "provider", message: "the connection was lost", retry: true },
    });
  });

  // Found in review: with its file gone, the program that keeps a lease inside held the machine awake for ever.
  it("ends its commands at the lease's end, whatever a command did to the lease's file", async () => {
    const machine = (spoil: ((file: string) => void) | undefined, seconds: number) => {
      const { root, file, keepers, provider } = keeping();
      const command = spawn("sleep", ["60"]);
      over.push(() => command.kill("SIGKILL"));
      const about = join(root, "proc", String(command.pid));
      mkdirSync(about, { recursive: true });
      writeFileSync(join(about, "environ"), "WORKENV_EXEC=ab12\0");
      const ended = new Promise<string | null>((done) => {
        command.once("close", (_code, signal) => done(signal));
      });
      const kept = keepLeaseInside(provider, "m1", seconds).then(async ({ code }) => {
        expect(code).toBe(0);
        await vi.waitFor(() => expect(keepers()).toHaveLength(1), 10_000);
        spoil?.(file);
      });
      return { command, ended, kept };
    };
    const renewed = machine(undefined, 600);
    const spoiled = [
      (file: string) => rmSync(file),
      (file: string) => writeFileSync(file, ""),
      (file: string) => writeFileSync(file, "tomorrow\n"),
      (file: string) => writeFileSync(file, "99999999999999999999999\n"),
    ].map((spoil) => machine(spoil, 1));
    await Promise.all([renewed, ...spoiled].map(({ kept }) => kept));
    expect(await Promise.all(spoiled.map(({ ended }) => ended))).toEqual(
      spoiled.map(() => "SIGKILL"),
    );
    expect(renewed.command.signalCode).toBeNull();
  }, 20_000);

  // Found in review: a crewmate read the end of its machine's lease as its own command killed.
  it("tells a command and a setup step the lease's end ended as the environment's end, and one killed before as its own code", async () => {
    const { root, keepers, provider } = keeping();
    const cloud = new MemoryCloud();
    const driver = new CloudDriver(
      { ...cloud.provider("alone", undefined, "environment"), open: provider.open },
      cloud.ledger(),
    );
    const spec = {
      base: { template: "base" },
      workspace: { mode: "inside" as const, path: join(root, "workspace") },
      network: { egress: "open" as const },
      lease: { seconds: 600 },
      labels: { owner: "mine" },
    };
    // It notes its variables where the keeper of this stand-in looks for them.
    const waits = (name: string) =>
      `mkdir -p '${root}'/proc/$$; echo "WORKENV_EXEC=$WORKENV_EXEC" >'${root}'/proc/$$/environ; : >'${root}/${name}'; exec sleep 60`;
    const begun = (name: string) =>
      vi.waitFor(() => expect(existsSync(join(root, name))).toBe(true), 10_000);
    const stopped = {
      failure: { kind: "provider", message: "the environment has stopped", retry: false },
    };

    await driver.create("task-1", spec);
    await vi.waitFor(() => expect(keepers()).toHaveLength(1), 10_000);
    const killed = await driver.exec("task-1", ["/bin/sh", "-c", "kill -KILL $$"]);
    expect(await killed.ended).toBe(137);
    const running = await driver.exec("task-1", ["/bin/sh", "-c", waits("command")]);
    await begun("command");
    await driver.renew("task-1", "mine", 1);
    await expect(running.ended).rejects.toMatchObject(stopped);

    const creating = driver.create("task-2", { ...spec, setup: [waits("setup")] });
    creating.catch(() => {});
    await begun("setup");
    await driver.renew("task-2", "mine", 1);
    await expect(creating).rejects.toMatchObject(stopped);
    // One served both creates and both renewals.
    expect(keepers()).toHaveLength(1);
  }, 20_000);

  // Found by the kit: a list beside a start saw the machine awake past its old lease, and stopped it again.
  it("leaves a machine that is waking awake while others list it, and starts it anew after a start that failed or never finished", async () => {
    const { root, file, provider } = keeping();
    const cloud = new MemoryCloud();
    const memory = cloud.provider("alone", undefined, "environment");
    let meanwhile: () => Promise<unknown> = async () => {};
    const ledger = cloud.ledger();
    const run = () =>
      new CloudDriver(
        {
          ...memory,
          open: provider.open,
          start: async (handle, seconds) => {
            await memory.start(handle, seconds);
            await meanwhile();
          },
          stop: async (handle) => {
            const machine = cloud.machines.get(handle);
            if (machine) machine.running = false;
          },
        },
        ledger,
      );
    const driver = run();
    await driver.create("task-1", {
      base: { template: "base" },
      workspace: { mode: "inside", path: join(root, "workspace") },
      network: { egress: "open" },
      lease: { seconds: 1 },
      labels: { owner: "mine" },
    });
    const state = async () => (await driver.get("task-1")).state;
    await vi.waitFor(async () => expect(await state()).toBe("stopped"), 10_000);

    meanwhile = async () => {
      throw new Error("lost");
    };
    await expect(driver.start("task-1", "mine", 600)).rejects.toThrow("lost");
    expect(await state()).toBe("stopped");
    meanwhile = () => driver.list("mine");
    expect((await driver.start("task-1", "mine", 1)).state).toBe("ready");

    // The app ends once the machine is awake, before the lease inside is set, and its next run takes over.
    await vi.waitFor(async () => expect(await state()).toBe("stopped"), 10_000);
    await new Promise<void>((awake) => {
      meanwhile = () => new Promise(() => awake());
      void driver.start("task-1", "mine", 600);
    });
    meanwhile = async () => {};
    const next = run();
    expect((await next.start("task-1", "mine", 600)).state).toBe("ready");
    expect(Number(readFileSync(file, "utf8")) * 1000).toBeGreaterThan(Date.now() + 500_000);
  }, 20_000);
});
const lost = Promise.reject(new LostOrOwn());
lost.catch(() => {});

/** E2B's program inside, whose command starts and whose input is answered as told. */
async function e2bAnswering(status: number, body: object, after: object[]) {
  const frame = (message: object, flags = 0) => {
    const json = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(5);
    head[0] = flags;
    head.writeUInt32BE(json.length, 1);
    return Buffer.concat([head, json]);
  };
  let more = () => {};
  const server = createServer(async (request, response) => {
    await buffer(request);
    if (request.url?.endsWith("/Start")) {
      response.writeHead(200, { "Content-Type": "application/connect+json" });
      response.write(frame({ event: { start: { pid: 7 } } }));
      more = () => {
        for (const message of after) response.write(frame(message));
        if (after.length > 0) response.end(frame({}, 2));
      };
      return;
    }
    if (request.url?.startsWith("/process.")) {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      return more();
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ sandboxID: "m1", state: "running", envdAccessToken: "t" }));
  });
  over.push(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return new E2b((use) => use("the-key"), { api: address, machines: address }).open("m1", "cat");
}

// Found at E2B with a free account, which refuses a size of the machine's own.
it("makes a machine of any size at an E2B account that may not resize one, and builds each size once", async () => {
  const standIn = new CloudStandIn("true");
  const api = await standIn.open(scratchDir("e2b-sizes-"));
  over.push(() => standIn.close());
  const e2b = () => new E2b((use) => use(KEY), { api, machines: api });
  const make = async (from: E2b, memoryMiB: number) => {
    const size = { cpus: 2, memoryMiB };
    const key = `${memoryMiB}-${standIn.machines.size}`;
    const machine = { key, template: "base", size, leaseSeconds: 60, tags: {} };
    return (await from.create(machine)).size;
  };
  const one = e2b();
  expect(await Promise.all([make(one, 4096), make(one, 8192), make(one, 512)])).toEqual([
    { cpus: 2, memoryMiB: 4096 },
    { cpus: 2, memoryMiB: 8192 },
    { cpus: 2, memoryMiB: 512 },
  ]);
  expect(await make(one, 4096)).toEqual({ cpus: 2, memoryMiB: 4096 });
  expect(await make(e2b(), 4096)).toEqual({ cpus: 2, memoryMiB: 4096 });
  const built = () => standIn.calls.filter((call) => call === "POST /v3/templates").length;
  expect(built()).toBe(2);
  // Found in review: a size whose template the person deleted failed until the app restarted.
  expect(standIn.deleteTemplate("workenv-base-2x4096")).toBe(true);
  expect(await make(one, 4096)).toEqual({ cpus: 2, memoryMiB: 4096 });
  expect(built()).toBe(3);
});

// "The task's browser reaches a page inside over the stream, never through a provider's public address" (INF-18980).
it("leaves no page inside an E2B machine open to whoever has its address", async () => {
  const standIn = new CloudStandIn("true");
  const api = await standIn.open(scratchDir("e2b-private-"));
  over.push(() => standIn.close());
  const size = { cpus: 2, memoryMiB: 512 };
  const machine = { key: "one", template: "base", size, leaseSeconds: 60, tags: {} };
  const e2b = new E2b((use) => use(KEY), { api, machines: api });
  const { handle } = await e2b.create(machine);
  const headers = { "E2b-Sandbox-Id": handle, "E2b-Sandbox-Port": "3000" };
  expect((await fetch(`${api}/page.html`, { headers })).status).toBe(403);
});

// Found with the list beside a start: a second sleep, refused, was asked for again once the machine had woken.
it("asks once for an Agent37 machine's sleep, which is refused while it falls asleep already", async () => {
  const asked: string[] = [];
  const api = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    response.writeHead(409, { "Content-Type": "application/json" }).end("{}");
  });
  over.push(() => api.close());
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address() as AddressInfo;
  const ssh = new Ssh(scratchDir("agent37-sleep-"), () => ({}));
  await new Agent37((use) => use(KEY), ssh, { api: `http://127.0.0.1:${port}` }).stop("m1");
  expect(asked).toEqual(["POST /v1/instances/m1/sleep"]);
});

// Found in a trial at boat.dev, which can take hours to erase a deleted machine's data: a close waited two minutes and failed.
it("is done with a boat.dev machine once its delete is taken", async () => {
  const standIn = new CloudStandIn("true");
  const folder = scratchDir("boat-delete-");
  const api = `${await standIn.open(folder)}/api/v1`;
  over.push(() => standIn.close());
  const boat = new Boat((use) => use(KEY), new Ssh(folder, () => ({})), api);
  const size = { cpus: 2, memoryMiB: 4096 };
  const tags = { of: "me" };
  const machine = { key: "one", template: "boat", size, leaseSeconds: 60, tags };
  const { handle } = await boat.create(machine);
  expect(await boat.list("of", "me")).toHaveLength(1);
  await boat.remove(handle);
  expect(await boat.list("of", "me")).toEqual([]);
  expect(await boat.inspect(handle)).toBeUndefined();
});

// Found in review: a command whose input E2B lost waited for it, and the app with it, for ever.
it("ends a command at E2B whose input was lost, and lets one that closed its input tell its own code", async () => {
  const lostInput = await e2bAnswering(502, { message: "no machine" }, []);
  lostInput.stdin.write("a line\n");
  await expect(lostInput.ended).rejects.toMatchObject({
    failure: { kind: "provider", message: "E2B lost the command's input", retry: true },
  });

  const end = { event: { end: { exitCode: 3, exited: true } } };
  const closed = await e2bAnswering(500, { code: "internal", message: "file already closed" }, [
    end,
  ]);
  closed.stdin.write("a line\n");
  expect(await closed.ended).toBe(3);
});

// Found in review: a caller that ended while its command started left it "running" for ever, and its machine's lease renewed with it.
it.skipIf(process.platform === "win32")(
  "ends a command whose output nobody came for, however much it wrote",
  async () => {
    const written = 400_000;
    const folder = scratchDir("exec-unfetched-");
    const far = ["#!/bin/sh", `head -c ${written} /dev/zero >&2 &`, `head -c ${written} /dev/zero`];
    writeFileSync(join(folder, "ssh"), [...far, "wait", ""].join("\n"), { mode: 0o755 });
    const ssh = new Ssh(join(folder, "state"), () => ({ PATH: `${folder}:${process.env.PATH}` }));
    const address = { host: "127.0.0.1", port: 9, user: "user", hostKey: "ssh-ed25519 AAAA" };
    const part = Buffer.alloc(written / 4).toString("base64");
    const parts = [{ stdout: part }, { stderr: part }].flatMap((data) =>
      new Array(4).fill({ data }),
    );
    const e2b = await e2bAnswering(
      200,
      {},
      parts.map((event) => ({ event })),
    );
    e2b.stdin.write("a line\n");
    for (const stream of [await ssh.open("m1", address, "true"), e2b]) {
      const ended = stream.ended.then(
        () => "ended",
        () => "ended",
      );
      const exec = async () => ({ ...stream, stop: async () => stream.drop() });
      const gate = new ExecGate({ exec }, 100);
      over.push(() => gate.close());
      await gate.open();
      const body = `${Buffer.from("an-environment").toString("base64")}\n0\n`;
      request({ socketPath: gate.path, path: "/exec", method: "POST" }).end(body);
      const waiting = new Promise((resolve) => setTimeout(resolve, 3000, "still running"));
      expect(await Promise.race([ended, waiting])).toBe("ended");
    }
  },
);

// Found in review: two commands at once could read a half-written host key, and a dead link held one for hours.
it.skipIf(process.platform === "win32")(
  "gives a connection's socket room on a Mac, keeps a machine's host key whole while others read it, and gives a silent link up within a minute",
  async () => {
    const folder = scratchDir("ssh-options-");
    writeFileSync(join(folder, "ssh"), '#!/bin/sh\nexec /usr/bin/ssh -G "$@"\n', { mode: 0o755 });
    const ssh = new Ssh(join(folder, "state"), () => ({ PATH: `${folder}:${process.env.PATH}` }));
    const open = async (hostKey: string) => {
      const address = { host: "127.0.0.1", port: 22, user: "root", hostKey };
      const stream = await ssh.open("m1", address, "true");
      const said = await text(stream.stdout);
      await stream.ended;
      return said;
    };
    const said = await open("ssh-ed25519 AAAAone");
    // Found at boat.dev from a Mac: its temporary folder's path left a connection's socket no room, and every command failed.
    const socket = /^controlpath (.+)$/m.exec(said)?.[1] as string;
    over.push(() => rmSync(dirname(socket), { recursive: true, force: true }));
    // macOS holds 104 with the end's zero, and `ssh` adds seventeen while it makes one.
    expect(socket.length).toBeLessThanOrEqual(104 - 1 - 17);
    const setting = (name: string) => Number(new RegExp(`^${name} (\\d+)$`, "m").exec(said)?.[1]);
    const silent = setting("serveraliveinterval") * setting("serveralivecountmax");
    expect(silent).toBeGreaterThan(0);
    expect(silent).toBeLessThanOrEqual(60);

    const file = join(folder, "state", "known-m1");
    const { ino } = statSync(file);
    await open("ssh-ed25519 AAAAone");
    expect(statSync(file).ino).toBe(ino);
    // What a reader has open stays as it was when another key comes.
    linkSync(file, join(folder, "open"));
    await open("ssh-ed25519 AAAAtwo");
    expect(readFileSync(join(folder, "open"), "utf8")).toBe("m1 ssh-ed25519 AAAAone\n");
    expect(readFileSync(file, "utf8")).toBe("m1 ssh-ed25519 AAAAtwo\n");
  },
);
