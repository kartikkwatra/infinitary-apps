import { PassThrough } from "node:stream";
import type {
  Found,
  NewMachine,
  Provider,
  Stream,
} from "../../worker-environments/drivers/cloud/provider.ts";
import { providerFailed } from "../../worker-environments/lib/protocol.ts";
import { MemoryComputer } from "./memoryRuntime";

type Machine = Found & { key: string; leases: number };

/** One account at a cloud provider, and the computer whose driver processes share it and one ledger. */
export class MemoryCloud extends MemoryComputer {
  readonly machines = new Map<string, Machine>();
  /** Every machine ever made, which is what a provider bills for. */
  bought = 0;
  /** Machines the account's list leaves out, as E2B's does for some moments after it made one. */
  readonly unlisted = new Set<string>();
  /** Each time given to a machine, in the order asked, and refused when it throws. */
  granting: (seconds: number, handle: string) => void = () => {};

  /** With a clock its machines stop as their leases end. */
  constructor(private readonly now?: () => number) {
    super();
  }

  #lease(machine: Machine, seconds: number): void {
    this.granting(seconds, machine.handle);
    machine.leases++;
    if (this.now) machine.endsAt = new Date(this.now() + seconds * 1000).toISOString();
  }

  #at(handle: string): Machine | undefined {
    const one = this.machines.get(handle);
    if (one?.endsAt && this.now && Date.parse(one.endsAt) <= this.now()) one.running = false;
    return one;
  }

  #each(): Machine[] {
    return [...this.machines.keys()].flatMap((handle) => this.#at(handle) ?? []);
  }

  /** One driver process's provider. `step` runs before each operation and again before its answer arrives. */
  provider(
    by: string,
    step: () => Promise<void> = async () => {},
    lease: Provider["lease"] = "provider",
  ): Provider {
    const saw = (did: "create" | "start" | "remove" | "run", handle: string) =>
      this.events.push({ by, did, handle });
    const running = (handle: string): Machine => {
      const one = this.#at(handle);
      if (!one?.running) throw providerFailed("not running", true);
      return one;
    };
    const found = ({ handle, tags, running, endsAt }: Machine): Found => ({
      handle,
      tags,
      running,
      ...(endsAt && { endsAt }),
    });
    return {
      name: "e2b",
      title: "Memory",
      template: "base",
      platform: { os: "linux", arch: "amd64" },
      isolation: "vm",
      lease,
      longestLeaseSeconds: 3600,
      size: () => ({ cpus: 2, memoryMiB: 4096 }),
      price: () => ({ hour: 1, afterLease: 0 }),
      create: async ({ key, tags, leaseSeconds }: NewMachine) => {
        await step();
        let one = [...this.machines.values()].find((machine) => machine.key === key);
        if (!one) {
          const handle = `m${this.bought + 1}`;
          one = { handle, key, tags, running: true, leases: 0 };
          this.#lease(one, leaseSeconds);
          this.bought++;
          this.machines.set(handle, one);
          saw("create", handle);
        }
        const answer = found(one);
        await step();
        return answer;
      },
      inspect: async (handle) => {
        await step();
        const one = this.#at(handle);
        return one && found(one);
      },
      list: async (tag, value) => {
        await step();
        return this.#each()
          .filter(({ handle, tags }) => tags[tag] === value && !this.unlisted.has(handle))
          .map(found);
      },
      all: async () => {
        await step();
        return this.#each().map(found);
      },
      remove: async (handle) => {
        await step();
        if (this.machines.delete(handle)) saw("remove", handle);
      },
      start: async (handle, seconds) => {
        await step();
        const one = this.#at(handle);
        if (!one) throw providerFailed("no such machine", false);
        this.#lease(one, seconds);
        one.running = true;
        saw("start", handle);
      },
      renew: async (handle, seconds) => {
        await step();
        this.#lease(running(handle), seconds);
      },
      open: async (handle): Promise<Stream> => {
        await step();
        running(handle);
        saw("run", handle);
        const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
        stdin.resume();
        stdout.end();
        stderr.end();
        return { stdin, stdout, stderr, ended: Promise.resolve(0), drop: () => {} };
      },
    };
  }
}
