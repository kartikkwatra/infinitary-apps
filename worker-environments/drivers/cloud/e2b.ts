import { createHash, randomUUID } from "node:crypto";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { type EnvironmentSpec, providerFailed, refused } from "../../lib/protocol.ts";
import {
  Api,
  type Found,
  KEPT_SECONDS,
  messageIn,
  type NewMachine,
  type Price,
  type Provider,
  type Size,
  type Stream,
  type WithKey,
} from "./provider.ts";

export type E2bAddresses = { api: string; machines: string };
const ADDRESSES: E2bAddresses = {
  api: "https://api.e2b.app",
  machines: "https://sandbox.e2b.app",
};

const USUAL: Size = { cpus: 2, memoryMiB: 4096 };
const TEMPLATE = "base";
const TEMPLATE_SIZE: Size = { cpus: 2, memoryMiB: 512 };
const MOST: Size = { cpus: 32, memoryMiB: 32_768 };
const MEMORY_STEP = 128;
/** Published per second: each processor, and each GiB of memory. */
const CPU_SECOND = 0.000014;
const GIB_SECOND = 0.0000045;

/** The port E2B's own program inside answers on. */
const INSIDE_PORT = "49983";
const PING_SECONDS = "50";
const BUILD_POLL_MS = 1000;
/** A machine is asked for within this time of its cost being set aside, or by another try, which finds the template built. */
const BUILD_MS = 2 * 60_000;
/** One message to a command's input holds this much at most. */
const INPUT_BYTES = 1024 * 1024;

type Listed = {
  sandboxID: string;
  metadata?: Record<string, string>;
  state: "running" | "paused";
  endAt?: string;
  cpuCount?: number;
  memoryMB?: number;
  envdAccessToken?: string;
};

type Build = { status: string; reason?: { message?: string } };

type ProcessEvent = {
  start?: { pid: number };
  data?: { stdout?: string; stderr?: string };
  end?: { exitCode?: number; exited?: boolean; status?: string; error?: string };
};

export class E2b implements Provider {
  readonly name = "e2b";
  readonly title = "E2B";
  readonly template = TEMPLATE;
  readonly platform = { os: "linux", arch: "amd64" } as const;
  readonly isolation = "vm";
  readonly lease = "provider";
  readonly longestLeaseSeconds = 24 * 60 * 60;
  readonly #api: Api;
  readonly #machines: string;
  readonly #tokens = new Map<string, string>();
  readonly #sized = new Map<string, Promise<string>>();

  constructor(withKey: WithKey, addresses: Partial<E2bAddresses> = {}) {
    const { api, machines } = { ...ADDRESSES, ...addresses };
    this.#api = new Api(api, (key) => ({ "X-API-Key": key }), withKey);
    this.#machines = machines;
  }

  size(asked: EnvironmentSpec["resources"] = {}): Size {
    const { cpus = USUAL.cpus, memoryMiB = USUAL.memoryMiB } = asked;
    if (cpus > MOST.cpus) throw refused("resources.cpus", `E2B has ${MOST.cpus} at most`);
    if (memoryMiB > MOST.memoryMiB) {
      throw refused("resources.memoryMiB", `E2B has ${MOST.memoryMiB} at most`);
    }
    return {
      cpus: Math.max(TEMPLATE_SIZE.cpus, 2 * Math.ceil(cpus / 2)),
      memoryMiB: Math.max(
        TEMPLATE_SIZE.memoryMiB,
        MEMORY_STEP * Math.ceil(memoryMiB / MEMORY_STEP),
      ),
    };
  }

  /** A paused machine is billed for nothing. */
  price({ cpus, memoryMiB }: Size): Price {
    return { hour: 3600 * (cpus * CPU_SECOND + (memoryMiB / 1024) * GIB_SECOND), afterLease: 0 };
  }

  async create({ key, template, size, leaseSeconds, tags }: NewMachine): Promise<Found> {
    const make = async (from: Promise<string>, key: string, allow: readonly number[] = []) =>
      this.#api.ask("/v2/sandboxes", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: {
          templateID: await from,
          timeout: leaseSeconds,
          // The end of a lease keeps the files, so that work still inside can be brought out.
          autoPause: true,
          pausedRetentionSeconds: KEPT_SECONDS,
          metadata: tags,
          // E2B otherwise serves every port inside, one on localhost too, to anyone who has its address.
          // This asks for a token there, and leaves the way to E2B's own program inside as it is.
          network: { allowPublicTraffic: false },
        },
        allow,
      });
    const from = this.#templateOf(template, size);
    let { status, body } = await make(from, key, [404]);
    if (status === 404) {
      // The person can delete a template of ours in their account, so it is looked for once more.
      // Under the first key E2B may only repeat its first answer.
      for (const [name, sized] of this.#sized) if (sized === from) this.#sized.delete(name);
      ({ body } = await make(this.#templateOf(template, size), `${key}-again`));
    }
    const { sandboxID } = body as Listed;
    const found = await this.inspect(sandboxID);
    if (!found) throw providerFailed("the machine is gone", true);
    return found;
  }

  /**
   * The template that makes machines of this size. A machine has its
   * template's size, and only some accounts may ask for another as it is
   * made, so each size gets a template of its own, built once in the account.
   */
  #templateOf(template: string, size: Size): Promise<string> {
    const { cpus, memoryMiB } = size;
    if (
      template === TEMPLATE &&
      cpus === TEMPLATE_SIZE.cpus &&
      memoryMiB === TEMPLATE_SIZE.memoryMiB
    ) {
      return Promise.resolve(template);
    }
    const plain = /^[a-z0-9-]+$/.test(template);
    const from = plain
      ? template
      : createHash("sha256").update(template).digest("hex").slice(0, 16);
    const name = `workenv-${from}-${cpus}x${memoryMiB}`;
    let sized = this.#sized.get(name);
    if (!sized) {
      sized = this.#built(name, template, size);
      this.#sized.set(name, sized);
      sized.catch(() => this.#sized.delete(name));
    }
    return sized;
  }

  async #built(name: string, template: string, { cpus, memoryMiB }: Size): Promise<string> {
    const until = Date.now() + BUILD_MS;
    const { status, body } = await this.#api.ask(`/v2/templates/${name}`, { allow: [404] });
    if (status === 404 || !(body as { defaultBuild?: object }).defaultBuild) {
      const made = await this.#api.ask("/v3/templates", {
        method: "POST",
        headers: { "Idempotency-Key": randomUUID() },
        body: { name, cpuCount: cpus, memoryMB: memoryMiB },
      });
      const { templateID, buildID } = made.body as { templateID: string; buildID: string };
      await this.#api.ask(`/v2/templates/${templateID}/builds/${buildID}`, {
        method: "POST",
        headers: { "Idempotency-Key": randomUUID() },
        body: { fromTemplate: template },
      });
      const path = `/templates/${templateID}/builds/${buildID}/status`;
      for (let build: Build = { status: "waiting" }; build.status !== "ready"; ) {
        if (build.status === "error") {
          const why = build.reason?.message ?? "no reason given";
          throw providerFailed(`E2B did not build a machine of this size: ${why}`, true);
        }
        if (Date.now() > until) break;
        await pause(BUILD_POLL_MS);
        build = (await this.#api.ask(path)).body as Build;
      }
    }
    if (Date.now() > until) {
      throw providerFailed("E2B is still building a machine of this size", true);
    }
    return name;
  }

  async inspect(handle: string): Promise<Found | undefined> {
    const { status, body } = await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}`, {
      allow: [404],
    });
    if (status === 404) return undefined;
    const listed = body as Listed;
    if (listed.envdAccessToken) this.#tokens.set(handle, listed.envdAccessToken);
    return foundIn(listed);
  }

  async list(tag: string, value: string): Promise<Found[]> {
    const metadata = new URLSearchParams({ [tag]: value }).toString();
    return (await this.#listed({ metadata })).filter(({ tags }) => tags[tag] === value);
  }

  all(): Promise<Found[]> {
    return this.#listed({});
  }

  async #listed(wanted: { metadata?: string }): Promise<Found[]> {
    const all: Found[] = [];
    let next: string | undefined;
    do {
      const query = new URLSearchParams({ ...wanted, state: "running,paused", limit: "100" });
      if (next) query.set("nextToken", next);
      const { body, next: after } = await this.#page(`/v2/sandboxes?${query}`);
      all.push(...(body as Listed[]).map(foundIn));
      next = after;
    } while (next);
    return all;
  }

  async #page(path: string): Promise<{ body: unknown; next?: string }> {
    const { body, headers } = await this.#api.ask(path);
    const next = headers.get("x-next-token");
    return { body, ...(next && { next }) };
  }

  async remove(handle: string): Promise<void> {
    await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}`, {
      method: "DELETE",
      allow: [404],
    });
    this.#tokens.delete(handle);
  }

  async start(handle: string, leaseSeconds: number): Promise<void> {
    await this.#api.ask(`/v2/sandboxes/${encodeURIComponent(handle)}/connect`, {
      method: "POST",
      body: { timeout: leaseSeconds },
    });
    this.#tokens.delete(handle);
  }

  async renew(handle: string, leaseSeconds: number): Promise<void> {
    await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}/timeout`, {
      method: "POST",
      body: { timeout: leaseSeconds },
    });
  }

  async #headers(handle: string): Promise<Record<string, string>> {
    if (!this.#tokens.has(handle)) await this.inspect(handle);
    const token = this.#tokens.get(handle);
    return {
      "E2b-Sandbox-Id": handle,
      "E2b-Sandbox-Port": INSIDE_PORT,
      "Connect-Protocol-Version": "1",
      Authorization: `Basic ${Buffer.from("root:").toString("base64")}`,
      ...(token && { "X-Access-Token": token }),
    };
  }

  async open(handle: string, script: string): Promise<Stream> {
    const headers = await this.#headers(handle);
    const over = new AbortController();
    const call = (method: string, body: object) =>
      fetch(`${this.#machines}/process.Process/${method}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
      });
    const response = await fetch(`${this.#machines}/process.Process/Start`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/connect+json",
        "Keepalive-Ping-Interval": PING_SECONDS,
      },
      body: enveloped({ process: { cmd: "/bin/sh", args: ["-c", script] }, stdin: true }),
      redirect: "error",
      signal: over.signal,
    }).catch(() => undefined);
    if (!response?.ok || !response.body) {
      const said = messageIn(await response?.json().catch(() => undefined));
      throw providerFailed(`E2B did not start the command: ${said}`, !response);
    }
    const events = messages(response.body);
    const pid = await firstPid(events).catch((error: unknown) => {
      over.abort();
      throw error;
    });
    const process = { pid };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let lost: Error | undefined;
    const send = async (method: string, body: object) => {
      const answer = await call(method, body).catch(() => undefined);
      const said = (await answer?.json().catch(() => undefined)) as { code?: string } | undefined;
      if (answer?.ok) return;
      // A command that ended, or closed its input, takes no more of it, which its own exit tells of.
      if (answer?.status === 404 || said?.code === "internal") throw new Error("input: closed");
      // Without this input the command could wait for ever, so its stream ends here.
      lost = providerFailed("E2B lost the command's input", true);
      over.abort();
      throw lost;
    };
    const give = (bytes: Buffer) =>
      send("SendInput", { process, input: { stdin: bytes.toString("base64") } });
    const stdin = new Writable({
      highWaterMark: INPUT_BYTES,
      write: (chunk: Buffer, _encoding, done) => void inParts(chunk, give).then(() => done(), done),
      writev: (chunks, done) => {
        const all = Buffer.concat(chunks.map(({ chunk }) => chunk as Buffer));
        inParts(all, give).then(() => done(), done);
      },
      final: (done) => void send("CloseStdin", { process }).then(() => done(), done),
    });
    stdin.on("error", () => {});
    const ended = (async () => {
      try {
        for await (const event of events) {
          if (event.data?.stdout) await written(stdout, event.data.stdout);
          if (event.data?.stderr) await written(stderr, event.data.stderr);
          if (event.end) return exitOf(event.end);
        }
        throw providerFailed("the stream ended before the command did", true);
      } catch (error) {
        throw lost ?? (over.signal.aborted ? providerFailed("the stream was let go", true) : error);
      } finally {
        stdout.end();
        stderr.end();
        over.abort();
      }
    })();
    ended.catch(() => {});
    return { stdin, stdout, stderr, ended, drop: () => over.abort() };
  }
}

function foundIn({ sandboxID, metadata = {}, state, endAt, cpuCount, memoryMB }: Listed): Found {
  return {
    handle: sandboxID,
    tags: metadata,
    running: state === "running",
    ...(cpuCount && memoryMB && { size: { cpus: cpuCount, memoryMiB: memoryMB } }),
    ...(endAt && { endsAt: endAt }),
  };
}

async function inParts(bytes: Buffer, give: (part: Buffer) => Promise<void>): Promise<void> {
  for (let at = 0; at < bytes.length; at += INPUT_BYTES) {
    await give(bytes.subarray(at, at + INPUT_BYTES));
  }
}

async function written(to: PassThrough, base64: string): Promise<void> {
  if (to.write(Buffer.from(base64, "base64")) || to.destroyed) return;
  await new Promise<void>((resolve) => {
    const go = () => {
      to.off("drain", go).off("close", go);
      resolve();
    };
    to.on("drain", go).on("close", go);
  });
}

/** A command ended by a signal gives a shell's own code for it. */
function exitOf({ exitCode = 0, exited, status = "" }: NonNullable<ProcessEvent["end"]>): number {
  if (exited !== false || exitCode > 0) return exitCode;
  const signal = /signal: (\w+)/.exec(status)?.[1];
  return 128 + (signal === "killed" ? 9 : signal === "interrupt" ? 2 : 15);
}

/** Connect's streaming frame: a byte of flags, four of length, then JSON. */
function enveloped(message: object): Uint8Array<ArrayBuffer> {
  const json = Buffer.from(JSON.stringify(message));
  const frame = new Uint8Array(5 + json.length);
  new DataView(frame.buffer).setUint32(1, json.length);
  frame.set(json, 5);
  return frame;
}

async function firstPid(events: AsyncGenerator<ProcessEvent>): Promise<number> {
  for (;;) {
    const { value, done } = await events.next();
    if (done) throw providerFailed("E2B did not start the command", true);
    if (value.start) return value.start.pid;
  }
}

const LAST_FRAME = 2;

export async function* messages(body: ReadableStream<Uint8Array>): AsyncGenerator<ProcessEvent> {
  let held: Buffer = Buffer.alloc(0);
  const reader = body.getReader();
  try {
    for (;;) {
      while (held.length >= 5) {
        const length = held.readUInt32BE(1);
        if (held.length < 5 + length) break;
        const flags = held[0] as number;
        const message = JSON.parse(held.toString("utf8", 5, 5 + length) || "{}");
        held = held.subarray(5 + length);
        if (flags & LAST_FRAME) {
          if (message.error) throw providerFailed(`E2B: ${messageIn(message)}`, true);
          return;
        }
        if (message.event) yield message.event as ProcessEvent;
      }
      const { value, done } = await reader.read();
      if (done) return;
      held = Buffer.concat([held, value]);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
