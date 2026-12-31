import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";

/**
 * E2B, boat.dev and Agent37 as their published API pages describe them, for
 * the parts the cloud driver calls. Each machine is a container of a runtime
 * on this computer, so a command inside is a real one. A key other than KEY is
 * refused. What it leaves out: a provider's own network, prices, limits and
 * timing (but for E2B's list, which leaves a new machine out for a while, and
 * its templates, which take a while to build), a real SSH server, and Agent37's sleep after a time without traffic.
 * A stop freezes a machine with its programs and cuts its streams, as it did
 * at all three in trials.
 *
 * `node cloudStandIn.ts <runtime> <folder> [image]` serves until it is ended,
 * and prints its address. The folder gets an `ssh` that leads to a machine's
 * container, for the front of a driver's search path.
 */

export const KEY = "stand-in-key";
/** How long E2B's list leaves out a machine it just made. */
const UNLISTED_MS = 2000;
const IMAGE = "docker.io/library/node:24-bookworm";

type Machine = {
  id: string;
  name: string;
  tags: Record<string, string>;
  cpus: number;
  memoryMiB: number;
  state: "running" | "stopped";
  madeAt: number;
  endsAt?: number;
  /** E2B answers anyone at the address of a port inside, unless the machine was made without it. */
  open?: boolean;
};

/** The parts of the three providers' requests this reads. */
type Sent = {
  name?: string;
  templateID?: string;
  timeout?: number;
  cpuCount?: number;
  memoryMB?: number;
  metadata?: Record<string, string>;
  network?: { allowPublicTraffic?: boolean };
  type?: string;
  ttlSeconds?: number;
  labels?: Record<string, string>;
  resources?: { cpu: number; memory: number };
};

const execute = promisify(execFile);

export class CloudStandIn {
  readonly machines = new Map<string, Machine>();
  /** Every call that changed something, as `POST /path`. */
  readonly calls: string[] = [];
  /** The person's key was revoked, so nothing asked with it is answered. */
  revoked = false;
  readonly #runtime: string;
  readonly #image: string;
  /** E2B's templates by name. Those of the person's own are built from another, and ready once asked about twice. */
  readonly #templates = new Map([["base", { cpus: 2, memoryMiB: 512, asked: 2 }]]);
  readonly #made = new Map<string, Promise<Machine>>();
  /** E2B's own program inside keeps a command running after its caller is gone, and reads what it says. */
  readonly #processes = new Map<
    string,
    { child: ChildProcessWithoutNullStreams; caller: ServerResponse }
  >();
  #folder = "";
  readonly #server = createServer({ requestTimeout: 0 }, (request, response) => {
    this.#route(request, response).catch((error: Error) => {
      if (response.headersSent) response.destroy();
      else reply(response, 500, { message: error.message });
    });
  });
  #clock: NodeJS.Timeout | undefined;

  constructor(runtime: string, image = IMAGE) {
    this.#runtime = runtime;
    this.#image = image;
  }

  /** Serves on loopback, and writes the `ssh` of this stand-in in `folder`. */
  async open(folder: string): Promise<string> {
    mkdirSync(folder, { recursive: true });
    this.#folder = folder;
    const lines = [
      "#!/bin/sh",
      'for word in "$@"; do',
      `  case $word in HostKeyAlias=*) machine=\${word#HostKeyAlias=} ;; esac`,
      "  script=$word",
      "done",
      `cuts='${folder}'/cuts-$machine`,
      'before=$(cat "$cuts" 2>/dev/null)',
      "exec 3<&0",
      `'${this.#runtime}' exec -i "stand-in-$machine" /bin/sh -c "\${script#sudo -n }" <&3 3<&- &`,
      "client=$!",
      "exec 3<&-",
      "trap 'kill \"$client\" 2>/dev/null' TERM INT HUP",
      "(",
      '  while [ "$(cat "$cuts" 2>/dev/null)" = "$before" ]; do sleep 0.2; done',
      '  kill -KILL "$client" 2>/dev/null',
      ") >/dev/null 2>&1 &",
      "watch=$!",
      'wait "$client"',
      "code=$?",
      'kill "$watch" 2>/dev/null',
      '[ "$(cat "$cuts" 2>/dev/null)" = "$before" ] || exit 255',
      // A lost connection is what a machine that stopped looks like from outside.
      `'${this.#runtime}' exec "stand-in-$machine" true </dev/null >/dev/null 2>&1 || exit 255`,
      "exit $code",
      "",
    ];
    writeFileSync(join(folder, "ssh"), lines.join("\n"), { mode: 0o755 });
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    this.#clock = setInterval(() => void this.#endLeases(), 500);
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    clearInterval(this.#clock);
    await Promise.all([...this.machines.values()].map((machine) => this.#remove(machine)));
    for (const { child } of this.#processes.values()) child.kill();
    this.#server.closeAllConnections();
    this.#server.close();
  }

  async #run(...args: string[]): Promise<void> {
    await execute(this.#runtime, args);
  }

  async #endLeases(): Promise<void> {
    for (const machine of this.machines.values()) {
      if (machine.state === "running" && machine.endsAt && machine.endsAt <= Date.now()) {
        await this.stop(machine);
      }
    }
  }

  /** Freezes a machine with its programs. Its streams are cut once this is done. */
  async stop(machine: Machine): Promise<void> {
    machine.state = "stopped";
    await this.#run("pause", machine.name).catch(() => {});
    this.cutStreams(machine);
  }

  /** The network between a machine's commands and their callers fails. The commands run on. */
  cutStreams({ id }: Machine): void {
    writeFileSync(join(this.#folder, `cuts-${id}`), randomUUID());
    for (const [name, { caller }] of this.#processes) {
      if (name.startsWith(`${id} `)) caller.destroy();
    }
  }

  /** The person deletes a template of their account. */
  deleteTemplate(name: string): boolean {
    return this.#templates.delete(name);
  }

  async #start(machine: Machine, seconds?: number): Promise<void> {
    if (machine.state === "stopped") await this.#run("unpause", machine.name);
    machine.state = "running";
    if (seconds) machine.endsAt = Date.now() + seconds * 1000;
  }

  async #remove(machine: Machine): Promise<void> {
    this.machines.delete(machine.id);
    if (machine.state === "stopped") {
      await this.#run("unpause", machine.name).catch(() => {});
    }
    await this.#run("rm", "-f", machine.name).catch(() => {});
  }

  /** A repeat with the same key gives the first one's machine. */
  #create(
    key: string,
    { cpus, memoryMiB, tags }: Pick<Machine, "cpus" | "memoryMiB" | "tags">,
    seconds?: number,
  ): Promise<Machine> {
    const made = this.#made.get(key);
    if (made) return made;
    const making = (async () => {
      const id = randomUUID().slice(0, 13);
      const name = `stand-in-${id}`;
      const size = ["--cpus", String(cpus), "--memory", `${memoryMiB}M`];
      await this.#run("run", "-d", "--name", name, ...size, this.#image, "sleep", "infinity");
      const machine: Machine = {
        id,
        name,
        tags,
        cpus,
        memoryMiB,
        state: "running",
        madeAt: Date.now(),
      };
      if (seconds) machine.endsAt = Date.now() + seconds * 1000;
      this.machines.set(id, machine);
      return machine;
    })();
    this.#made.set(key, making);
    return making;
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method = "GET", headers } = request;
    const url = new URL(request.url ?? "/", "http://stand-in");
    const { "e2b-sandbox-id": inside, "e2b-sandbox-port": port = "49983" } = headers;
    if (inside && port !== "49983") {
      const open = this.machines.get(String(inside))?.open;
      return reply(response, open ? 200 : 403, {});
    }
    if (url.pathname.startsWith("/process.Process/")) return this.#process(url, request, response);
    const known = headers["x-api-key"] === KEY || headers.authorization === `Bearer ${KEY}`;
    if (!known || this.revoked) {
      return reply(response, 401, { message: "no such key" });
    }
    if (method !== "GET") this.calls.push(`${method} ${url.pathname}`);
    const sent = await buffer(request);
    const body = sent.length > 0 ? JSON.parse(sent.toString()) : {};
    const key = String(headers["idempotency-key"] ?? randomUUID());
    if (url.pathname.startsWith("/api/v1/")) return this.#boat(url, method, body, key, response);
    if (url.pathname.startsWith("/v1/")) return this.#agent37(url, method, body, key, response);
    return this.#e2b(url, method, body, key, response);
  }

  async #e2b(url: URL, method: string, body: Sent, key: string, response: ServerResponse) {
    const shown = (machine: Machine) => ({
      sandboxID: machine.id,
      metadata: machine.tags,
      state: machine.state === "running" ? "running" : "paused",
      endAt: new Date(machine.endsAt ?? 0).toISOString(),
      cpuCount: machine.cpus,
      memoryMB: machine.memoryMiB,
      envdAccessToken: `token-${machine.id}`,
    });
    const [, first, second, third, fourth] = url.pathname.split("/");
    if (second === "templates" || first === "templates") {
      const name = String(first === "templates" ? second : (third ?? body.name));
      const { cpuCount: cpus = 2, memoryMB: memoryMiB = 512 } = body;
      if (method === "POST" && !third) {
        this.#templates.set(name, { cpus, memoryMiB, asked: 0 });
        return reply(response, 202, { templateID: name, buildID: "build" });
      }
      const template = this.#templates.get(name);
      if (!template) return reply(response, 404, { message: "no such template" });
      if (method === "POST") return void response.writeHead(202).end();
      const ready = first === "v2" ? template.asked >= 2 : ++template.asked >= 2;
      if (first === "v2") return reply(response, 200, ready ? { defaultBuild: {} } : {});
      return reply(response, 200, { status: ready ? "ready" : "building" });
    }
    if (first === "v2" && second === "sandboxes" && !third) {
      if (method === "GET") {
        const wanted = [...new URLSearchParams(url.searchParams.get("metadata") ?? "")];
        const all = [...this.machines.values()].filter(
          ({ tags, madeAt }) =>
            madeAt + UNLISTED_MS <= Date.now() &&
            wanted.every(([name, value]) => tags[name] === value),
        );
        return reply(response, 200, all.map(shown));
      }
      if (body.cpuCount || body.memoryMB) {
        const message = "Resizable templates are not enabled for your team";
        return reply(response, 400, { message });
      }
      const template = this.#templates.get(body.templateID ?? "");
      if (!template || template.asked < 2) {
        return reply(response, 404, { message: "no such template" });
      }
      const { cpus, memoryMiB } = template;
      const { metadata: tags = {} } = body;
      const machine = await this.#create(key, { cpus, memoryMiB, tags }, body.timeout);
      machine.open = body.network?.allowPublicTraffic ?? true;
      return reply(response, 201, shown(machine));
    }
    const [id, what] = first === "v2" ? [third, fourth] : [second, third];
    const machine = this.machines.get(id ?? "");
    if (!machine) return reply(response, 404, { message: "no such sandbox" });
    if (method === "DELETE") {
      await this.#remove(machine);
      return void response.writeHead(204).end();
    }
    if (what === "connect") await this.#start(machine, body.timeout);
    if (what === "timeout") {
      if (machine.state !== "running") return reply(response, 404, { message: "not running" });
      machine.endsAt = Date.now() + (body.timeout ?? 0) * 1000;
      return void response.writeHead(204).end();
    }
    return reply(response, 200, shown(machine));
  }

  async #boat(url: URL, method: string, body: Sent, key: string, response: ServerResponse) {
    const shown = (machine: Machine) => ({
      sandbox: {
        id: machine.id,
        state: machine.state === "running" ? "idle" : "archived",
        labels: machine.tags,
        archiveAfter: new Date(machine.endsAt ?? 0).toISOString(),
      },
    });
    const [, , , kind, id, what] = url.pathname.split("/");
    // The erasing after a delete can take hours, so here it never ends.
    if (kind === "deletion-operations") {
      return reply(response, 200, { operation: { id, status: "pending" } });
    }
    if (!id && method === "GET") {
      const label = url.searchParams.get("label");
      const [name = "", value] = (label ?? "").split("=");
      const all = [...this.machines.values()].filter(
        ({ tags }) => label === null || tags[name] === value,
      );
      return reply(response, 200, {
        sandboxes: all.map((machine) => shown(machine).sandbox),
        pageInfo: { hasMore: false, nextCursor: null },
      });
    }
    if (!id) {
      const [cpus, memoryMiB] = body.type === "small" ? [2, 4096] : [4, 8192];
      const { labels: tags = {}, ttlSeconds } = body;
      return reply(
        response,
        201,
        shown(await this.#create(key, { cpus, memoryMiB, tags }, ttlSeconds)),
      );
    }
    const machine = this.machines.get(id);
    if (!machine) return reply(response, 404, { message: "no such sandbox" });
    if (method === "DELETE") {
      await this.#remove(machine);
      return reply(response, 202, { operation: { id: `delete-${id}`, status: "pending" } });
    }
    if (what === "sshkey") {
      return reply(response, 200, {
        hostKey: "ssh-ed25519 AAAAstandin",
        machineIp: "127.0.0.1",
        sshEndpoint: null,
      });
    }
    if (what === "resume") await this.#start(machine, body.ttlSeconds);
    if (method === "PATCH") machine.endsAt = Date.now() + (body.ttlSeconds ?? 0) * 1000;
    return reply(response, 200, shown(machine));
  }

  async #agent37(url: URL, method: string, body: Sent, key: string, response: ServerResponse) {
    const shown = ({ id, state, tags: metadata }: Machine) => ({
      id,
      status: state === "running" ? "running" : "sleeping",
      metadata,
    });
    const [, , kind, id, what] = url.pathname.split("/");
    if (kind === "ssh-keys") return reply(response, 200, {});
    if (!id && method === "GET") {
      return reply(response, 200, { data: [...this.machines.values()].map(shown) });
    }
    if (!id) {
      const { cpu: cpus, memory } = body.resources ?? { cpu: 2, memory: 4 };
      const wanted = { cpus, memoryMiB: memory * 1024, tags: body.metadata ?? {} };
      return reply(response, 201, shown(await this.#create(key, wanted)));
    }
    const machine = this.machines.get(id);
    if (!machine) return reply(response, 404, { error: { code: "not_found", message: "gone" } });
    if (method === "DELETE") await this.#remove(machine);
    if (what === "sleep") await this.stop(machine);
    if (what === "start") await this.#start(machine);
    return reply(response, 200, shown(machine));
  }

  /** E2B's process stream: JSON messages in frames of a byte of flags and four of length. */
  async #process(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const machine = this.machines.get(String(request.headers["e2b-sandbox-id"]));
    const token = request.headers["x-access-token"];
    if (!machine || token !== `token-${machine.id}` || machine.state !== "running") {
      return reply(response, 502, { message: "the sandbox is not running" });
    }
    if (request.headers["x-api-key"]) return reply(response, 400, { message: "a key came here" });
    const sent = await buffer(request);
    if (!url.pathname.endsWith("/Start")) {
      const { process, input } = JSON.parse(sent.toString());
      const child = this.#processes.get(`${machine.id} ${process.pid}`)?.child;
      if (!child) return reply(response, 404, { message: "no such process" });
      if (input) {
        const bytes = Buffer.from(input.stdin, "base64");
        await new Promise<void>((resolve) => child.stdin.write(bytes, () => resolve()));
      } else child.stdin.end();
      return reply(response, 200, {});
    }
    const start = JSON.parse(sent.subarray(5).toString());
    const { cmd, args } = start.process;
    const child = spawn(this.#runtime, ["exec", "-i", machine.name, cmd, ...args]);
    const pid = child.pid ?? 0;
    const name = `${machine.id} ${pid}`;
    this.#processes.set(name, { child, caller: response });
    child.stdin.on("error", () => {});
    const tell = (message: object, flags = 0) => {
      if (response.destroyed) return;
      const json = Buffer.from(JSON.stringify(message));
      const head = Buffer.alloc(5);
      head[0] = flags;
      head.writeUInt32BE(json.length, 1);
      response.write(Buffer.concat([head, json]));
    };
    response.writeHead(200, { "Content-Type": "application/connect+json" });
    tell({ event: { start: { pid } } });
    child.stdout.on("data", (chunk: Buffer) =>
      tell({ event: { data: { stdout: chunk.toString("base64") } } }),
    );
    child.stderr.on("data", (chunk: Buffer) =>
      tell({ event: { data: { stderr: chunk.toString("base64") } } }),
    );
    child.once("close", (code) => {
      this.#processes.delete(name);
      if (machine.state === "running") {
        tell({ event: { end: { exitCode: code ?? 0, exited: true, status: `exit ${code}` } } });
        tell({}, 2);
      } else tell({ error: { code: "unavailable", message: "the sandbox stopped" } }, 2);
      response.end();
    });
  }
}

function reply(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

if (import.meta.main) {
  const [runtime, folder, image] = process.argv.slice(2);
  if (!runtime || !folder) {
    console.error("node cloudStandIn.ts <runtime> <folder> [image]");
    process.exit(64);
  }
  const standIn = new CloudStandIn(runtime, image);
  console.log(await standIn.open(folder));
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void standIn.close().then(() => process.exit()));
  }
}
