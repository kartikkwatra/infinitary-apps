import { setTimeout as pause } from "node:timers/promises";
import { type EnvironmentSpec, providerFailed } from "../../lib/protocol.ts";
import {
  Api,
  type Found,
  type NewMachine,
  type Price,
  type Provider,
  type Size,
  type Stream,
  smallest,
  type WithKey,
} from "./provider.ts";
import type { Ssh, SshAddress } from "./ssh.ts";

const ADDRESS = "https://boat.dev/api/v1";
const POLL_MS = 1000;
const READY_POLLS = 180;

const USUAL: Size = { cpus: 4, memoryMiB: 8192 };
/** Published sizes and their US dollars for an hour. */
const TYPES = [
  { type: "small", cpus: 2, memoryMiB: 4096, hour: 0.018 },
  { type: "default", cpus: 4, memoryMiB: 8192, hour: 0.036 },
] as const;

/** Whether a machine runs, and whether it can take a command yet. */
const READY = new Set(["ready", "idle", "running"]);
const STOPPED = new Set(["archiving", "archived", "stopped", "error", "cancelled"]);

type Listed = {
  id: string;
  state: string;
  labels?: Record<string, string>;
  archiveAfter?: string | null;
  error?: string | null;
};
type SshReply = { hostKey: string; machineIp: string | null; sshEndpoint: string | null };

export class Boat implements Provider {
  readonly name = "boat";
  readonly title = "boat.dev";
  readonly template = "boat";
  readonly platform = { os: "linux", arch: "amd64" } as const;
  readonly isolation = "vm";
  readonly lease = "provider";
  readonly longestLeaseSeconds = 30 * 24 * 60 * 60;
  readonly #api: Api;
  readonly #ssh: Ssh;
  /** Kept until the machine starts again, which gives it another address and another host key. */
  readonly #addresses = new Map<string, Promise<SshAddress>>();

  constructor(withKey: WithKey, ssh: Ssh, address = ADDRESS) {
    this.#api = new Api(address, (key) => ({ Authorization: `Bearer ${key}` }), withKey);
    this.#ssh = ssh;
  }

  size(asked: EnvironmentSpec["resources"]): Size {
    const { cpus, memoryMiB } = smallest(TYPES, asked, USUAL);
    return { cpus, memoryMiB };
  }

  /** A stopped machine is billed for nothing, and a stop begins within seconds of its time. */
  price({ cpus }: Size): Price {
    const { hour } = TYPES.find((one) => one.cpus === cpus) ?? TYPES[1];
    return { hour, afterLease: 0 };
  }

  async create({ key, size, leaseSeconds, tags }: NewMachine): Promise<Found> {
    const { type } = TYPES.find((one) => one.cpus === size.cpus) ?? TYPES[1];
    const { body } = await this.#api.ask("/sandboxes", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: {
        type,
        ttlSeconds: leaseSeconds,
        labels: tags,
        // The account's own secrets stay out of it.
        noEnv: true,
      },
    });
    return this.#ready((body as { sandbox: Listed }).sandbox.id);
  }

  async #ready(handle: string): Promise<Found> {
    for (let poll = 0; poll < READY_POLLS; poll++) {
      const listed = await this.#read(handle);
      if (!listed) throw providerFailed("the machine is gone", true);
      if (READY.has(listed.state)) return foundIn(listed);
      if (listed.state === "error" || listed.state === "cancelled") {
        throw providerFailed(`the machine did not start: ${listed.error ?? listed.state}`, true);
      }
      await pause(POLL_MS);
    }
    throw providerFailed("the machine did not start in time", true);
  }

  async #read(handle: string): Promise<Listed | undefined> {
    const { status, body } = await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}`, {
      allow: [404],
    });
    return status === 404 ? undefined : (body as { sandbox: Listed }).sandbox;
  }

  async inspect(handle: string): Promise<Found | undefined> {
    const listed = await this.#read(handle);
    return listed && foundIn(listed);
  }

  async list(tag: string, value: string): Promise<Found[]> {
    const tagged = await this.#listed({ label: `${tag}=${value}` });
    return tagged.filter(({ tags }) => tags[tag] === value);
  }

  all(): Promise<Found[]> {
    return this.#listed({});
  }

  async #listed(wanted: { label?: string }): Promise<Found[]> {
    const all: Found[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ ...wanted, limit: "200" });
      if (cursor) query.set("cursor", cursor);
      const { body } = await this.#api.ask(`/sandboxes?${query}`);
      const page = body as {
        sandboxes: Listed[];
        pageInfo?: { hasMore?: boolean; nextCursor?: string | null };
      };
      all.push(...page.sandboxes.map(foundIn));
      cursor = page.pageInfo?.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    } while (cursor);
    return all;
  }

  /**
   * A taken delete cannot be cancelled, ends the billing and takes the machine
   * out of every list at once. boat.dev erases the data behind it for up to six
   * hours after its last upload, which no close waits for.
   */
  async remove(handle: string): Promise<void> {
    this.#addresses.delete(handle);
    await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}`, {
      method: "DELETE",
      headers: { "X-Ascii-Confirm-Delete": handle },
      allow: [404],
    });
  }

  async start(handle: string, leaseSeconds: number): Promise<void> {
    this.#addresses.delete(handle);
    await this.forget(handle);
    // A stop still under way refuses a resume until it ends.
    for (let poll = 0; (await this.#read(handle))?.state === "archiving"; poll++) {
      if (poll === READY_POLLS) throw providerFailed("the machine is still stopping", true);
      await pause(POLL_MS);
    }
    await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}/resume`, {
      method: "POST",
      body: { ttlSeconds: leaseSeconds },
    });
    await this.#ready(handle);
  }

  async renew(handle: string, leaseSeconds: number): Promise<void> {
    await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}`, {
      method: "PATCH",
      body: { ttlSeconds: leaseSeconds },
    });
  }

  async forget(handle: string): Promise<void> {
    await this.#ssh.forget(handle);
  }

  async open(handle: string, script: string): Promise<Stream> {
    let address = this.#addresses.get(handle);
    if (!address) {
      address = this.#address(handle);
      this.#addresses.set(handle, address);
      address.catch(() => this.#addresses.delete(handle));
    }
    return this.#ssh.open(handle, await address, script);
  }

  async #address(handle: string): Promise<SshAddress> {
    const { body } = await this.#api.ask(`/sandboxes/${encodeURIComponent(handle)}/sshkey`, {
      method: "POST",
      body: { key: await this.#ssh.publicKey() },
    });
    const { hostKey, machineIp, sshEndpoint } = body as SshReply;
    const at = sshEndpoint?.lastIndexOf(":") ?? -1;
    const host = sshEndpoint ? sshEndpoint.slice(0, at) : machineIp;
    if (!host || !hostKey) throw providerFailed("boat.dev gave no address for the machine", true);
    const port = sshEndpoint ? Number(sshEndpoint.slice(at + 1)) : 22;
    return { host, port, user: "user", hostKey };
  }
}

function foundIn({ id, state, labels = {}, archiveAfter }: Listed): Found {
  return {
    handle: id,
    tags: labels,
    running: !STOPPED.has(state),
    ...(archiveAfter && { endsAt: archiveAfter }),
  };
}
