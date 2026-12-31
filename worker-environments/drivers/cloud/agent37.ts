import { createServer, type Server, type Socket } from "node:net";
import { type EnvironmentSpec, providerFailed } from "../../lib/protocol.ts";
import {
  Api,
  type Found,
  KEPT_SECONDS,
  type NewMachine,
  type Price,
  type Provider,
  type Size,
  type Stream,
  smallest,
  type WithKey,
} from "./provider.ts";
import type { Ssh, SshAddress } from "./ssh.ts";

export type Agent37Addresses = { api: string; machine: (handle: string) => string };
const ADDRESSES: Agent37Addresses = {
  api: "https://api.agent37.com",
  machine: (handle) => `wss://${handle}-22022.agent37.app`,
};

/** The shortest time without traffic after which Agent37 puts a machine to sleep. */
const IDLE_SECONDS = 300;
const HOURS_A_MONTH = 720;
const CPU_MONTH = 0.8;
const GIB_MONTH = 0.7;
const DISK_GB_MONTH = 0.08;
/** A sleeping machine is deleted within an hour of its time. */
const DELETED_SECONDS = 60 * 60;

const USUAL: Size = { cpus: 2, memoryMiB: 4096 };
const SHAPES = [
  { cpus: 2, memoryMiB: 4096, diskGb: 4 },
  { cpus: 4, memoryMiB: 8192, diskGb: 6 },
  { cpus: 4, memoryMiB: 16_384, diskGb: 12 },
  { cpus: 4, memoryMiB: 32_768, diskGb: 24 },
] as const;
const shapeOf = ({ cpus, memoryMiB }: Size) =>
  SHAPES.find((one) => one.cpus === cpus && one.memoryMiB === memoryMiB) ?? SHAPES[0];

const STOPPED = new Set(["sleeping", "stopped"]);

type Listed = { id: string; status: string; metadata?: Record<string, string> | null };

/**
 * Agent37 has no lease of its own, only sleep after a time without traffic.
 * The driver's program inside ends every command when the lease runs out
 * (`driver.ts`), so the traffic stops and Agent37 puts the machine to sleep.
 */
export class Agent37 implements Provider {
  readonly name = "agent37";
  readonly title = "Agent37";
  readonly template = "agent37-base";
  readonly platform = { os: "linux", arch: "amd64" } as const;
  readonly isolation = "container";
  readonly lease = "environment";
  readonly longestLeaseSeconds = 24 * 60 * 60;
  readonly #api: Api;
  readonly #withKey: WithKey;
  readonly #ssh: Ssh;
  readonly #machine: (handle: string) => string;
  readonly #doors = new Map<string, Promise<Door>>();
  #registered: Promise<void> | undefined;

  constructor(withKey: WithKey, ssh: Ssh, addresses: Partial<Agent37Addresses> = {}) {
    const { api, machine } = { ...ADDRESSES, ...addresses };
    this.#api = new Api(api, (key) => ({ Authorization: `Bearer ${key}` }), withKey);
    this.#withKey = withKey;
    this.#ssh = ssh;
    this.#machine = machine;
  }

  size(asked: EnvironmentSpec["resources"]): Size {
    const { cpus, memoryMiB } = smallest(SHAPES, asked, USUAL);
    return { cpus, memoryMiB };
  }

  price(size: Size): Price {
    const disk = (shapeOf(size).diskGb * DISK_GB_MONTH) / HOURS_A_MONTH;
    const awake = (size.cpus * CPU_MONTH + (size.memoryMiB / 1024) * GIB_MONTH) / HOURS_A_MONTH;
    const hour = awake + disk;
    // It is awake until nothing has reached it for its idle time, and a started minute counts whole.
    const lingers = ((IDLE_SECONDS + 120) / 3600) * hour;
    return { hour, afterLease: lingers + ((KEPT_SECONDS + DELETED_SECONDS) / 3600) * disk };
  }

  async create({ key, template, size, tags }: NewMachine): Promise<Found> {
    // A new machine takes the account's keys as it starts, and a running one only minutes later.
    await this.#register();
    const { memoryMiB, cpus } = size;
    const { body } = await this.#api.ask("/v1/instances", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: {
        template,
        resources: { cpu: cpus, memory: memoryMiB / 1024, disk: shapeOf(size).diskGb },
        metadata: tags,
        auto_sleep: true,
        // Only the driver wakes it, so that no stray request starts its bill again.
        auto_wake: false,
        idle_timeout_seconds: IDLE_SECONDS,
        auto_delete_seconds: KEPT_SECONDS,
      },
    });
    return foundIn(body as Listed);
  }

  #register(): Promise<void> {
    this.#registered ??= (async () => {
      await this.#api.ask("/v1/ssh-keys", {
        method: "POST",
        body: { public_key: await this.#ssh.publicKey(), name: "worker-environments" },
        allow: [409],
      });
    })().catch((error: unknown) => {
      this.#registered = undefined;
      throw error;
    });
    return this.#registered;
  }

  async inspect(handle: string): Promise<Found | undefined> {
    const { status, body } = await this.#api.ask(`/v1/instances/${encodeURIComponent(handle)}`, {
      allow: [404],
    });
    return status === 404 ? undefined : foundIn(body as Listed);
  }

  async list(tag: string, value: string): Promise<Found[]> {
    return (await this.all()).filter(({ tags }) => tags[tag] === value);
  }

  async all(): Promise<Found[]> {
    const { body } = await this.#api.ask("/v1/instances");
    return (body as { data: Listed[] }).data.map(foundIn);
  }

  async remove(handle: string): Promise<void> {
    await this.#api.ask(`/v1/instances/${encodeURIComponent(handle)}`, {
      method: "DELETE",
      allow: [404],
    });
  }

  async start(handle: string): Promise<void> {
    await this.#shut(handle);
    await this.#settled(`/v1/instances/${encodeURIComponent(handle)}/start`);
  }

  /** The program inside keeps the time; Agent37 has nothing to renew. */
  async renew(): Promise<void> {}

  /** Refused while the machine is falling asleep already. Asked again later, it could put one to sleep that was started since. */
  async stop(handle: string): Promise<void> {
    await this.#api.ask(`/v1/instances/${encodeURIComponent(handle)}/sleep`, {
      method: "POST",
      allow: [409],
    });
  }

  /** While a machine is falling asleep every other call to it is refused, for tens of seconds. */
  async #settled(path: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const { status } = await this.#api.ask(path, { method: "POST", allow: [409] });
      if (status !== 409) return;
      if (attempt === 60) throw providerFailed("the machine is still falling asleep", true);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  async forget(handle: string): Promise<void> {
    await this.#ssh.forget(handle);
    await this.#shut(handle);
  }

  /** Ends the connections through it too: `ssh` would hand its next commands to one that leads to a machine asleep since. */
  async #shut(handle: string): Promise<void> {
    const door = this.#doors.get(handle);
    this.#doors.delete(handle);
    const { server, through } = (await door?.catch(() => undefined)) ?? {};
    server?.close();
    for (const socket of through ?? []) socket.destroy();
  }

  async open(handle: string, script: string): Promise<Stream> {
    let door = this.#doors.get(handle);
    if (!door) {
      door = this.#door(handle);
      this.#doors.set(handle, door);
      door.catch(() => this.#doors.delete(handle));
    }
    const { port } = (await door).server.address() as { port: number };
    const address: SshAddress = { host: "127.0.0.1", port, user: "root" };
    return this.#ssh.open(handle, address, script);
  }

  /**
   * A port on this computer's loopback that leads to the machine's SSH
   * server. The key for the way there stays in this process, and whoever else
   * finds the port still meets the machine's own check of the SSH key.
   */
  #door(handle: string): Promise<Door> {
    const through = new Set<Socket>();
    const server = createServer((socket) => {
      through.add(socket);
      socket.once("close", () => through.delete(socket));
      void this.#carry(handle, socket);
    });
    server.unref();
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve({ server, through }));
    });
  }

  async #carry(handle: string, socket: Socket): Promise<void> {
    socket.on("error", () => {});
    const way = await this.#withKey(
      async (key) =>
        // Node's own client takes headers, which the browser's type leaves out.
        new WebSocket(this.#machine(handle), {
          headers: { "X-Agent37-Key": key },
        } as unknown as string[]),
    ).catch(() => undefined);
    if (!way) return void socket.destroy();
    way.binaryType = "arraybuffer";
    way.addEventListener("message", ({ data }) => {
      socket.write(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer));
    });
    way.addEventListener("close", () => socket.end());
    way.addEventListener("error", () => socket.destroy());
    socket.once("close", () => way.close());
    const send = () => {
      socket.on("data", (chunk) => {
        way.send(chunk);
        if (way.bufferedAmount < MOST_WAITING) return;
        socket.pause();
        const again = setInterval(() => {
          if (way.bufferedAmount >= MOST_WAITING && way.readyState === WebSocket.OPEN) return;
          clearInterval(again);
          socket.resume();
        }, 20);
      });
    };
    if (way.readyState === WebSocket.OPEN) send();
    else way.addEventListener("open", send, { once: true });
  }
}

type Door = { server: Server; through: Set<Socket> };

const MOST_WAITING = 4 * 1024 * 1024;

function foundIn({ id, status, metadata }: Listed): Found {
  return { handle: id, tags: metadata ?? {}, running: !STOPPED.has(status) };
}
