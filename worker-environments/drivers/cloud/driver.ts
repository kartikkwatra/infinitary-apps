import { createHash, randomBytes } from "node:crypto";
import {
  asked,
  type DriverFacts,
  type Environment,
  EnvironmentError,
  type EnvironmentSpec,
  type Failure,
  PROTOCOL_VERSION,
  providerFailed,
  refused,
  refuseUnsupported,
  specDigest,
} from "../../lib/protocol.ts";
import type { Handlers } from "../../lib/serve.ts";
import type { Ledger } from "../container/ledger.ts";
import { endMarked, keepLeaseInside, runInside, startInside } from "./inside.ts";
import type { Found, Provider, Size, Stream } from "./provider.ts";

export const DRIVER_VERSION = "0.1.0";

const OWNER = "workenv-owner";
const FACTS = "workenv-facts";
/** The least any provider takes for one tag's value. */
const TAG_CHARACTERS = 240;

/** Makes the workspace folder, and a name for the machine that programs such as git can look up. */
const FIRST_COMMAND = `
mkdir -p -- "$1" || exit 1
grep -qsw -- "$(hostname)" /etc/hosts || echo "127.0.0.1 $(hostname)" >>/etc/hosts
exit 0
`;

/** Settled at create, and kept at the provider so that another computer's list needs no record of its own. */
type Facts = Omit<Environment, "state" | "leaseEndsAt" | "failure"> & { leaseSeconds: number };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** What a shell gives for a command ended with KILL, as the program that keeps a lease inside ends them. */
const KILLED = 137;
/** How long before the end in the ledger the one inside can come: it is set first, and its answer takes a while to arrive. */
const LEASE_LAG_MS = 5_000;

const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

function tagsOf(facts: Facts): Record<string, string> {
  const text = Buffer.from(JSON.stringify(facts)).toString("base64url");
  const parts = text.match(new RegExp(`.{1,${TAG_CHARACTERS}}`, "g")) ?? [];
  return {
    [OWNER]: sha256(facts.owner),
    ...Object.fromEntries(parts.map((part, index) => [`${FACTS}-${index}`, part])),
  };
}

function factsOf({ tags }: Found): Facts | undefined {
  let text = "";
  for (let index = 0; tags[`${FACTS}-${index}`] !== undefined; index++) {
    text += tags[`${FACTS}-${index}`];
  }
  try {
    return JSON.parse(Buffer.from(text, "base64url").toString());
  } catch {
    return undefined;
  }
}

export type Account = {
  environments: Environment[];
  others: Pick<Found, "handle" | "running">[];
};

export type Running = Stream & {
  /** Ends the command and everything it started. */
  stop(): Promise<void>;
};

/**
 * One driver for every cloud provider. What it must remember of an id with no
 * machine is in the ledger the container driver keeps too; everything else is
 * at the provider.
 */
export class CloudDriver {
  readonly provider: Provider;
  readonly #ledger: Ledger;
  readonly #creating = new Map<string, Promise<Environment>>();
  readonly #workspaces = new Map<string, string>();
  /** Awake before the ledger tells their new lease, so nobody who asks about them stops them for the old one. */
  readonly #starting = new Set<string>();

  constructor(provider: Provider, ledger: Ledger) {
    this.provider = provider;
    this.#ledger = ledger;
  }

  handlers(): Handlers {
    return {
      initialize: async () => this.facts(),
      "environment/create": ({ id, spec }) => this.create(id, spec),
      "environment/get": ({ id }) => this.get(id),
      "environment/list": async ({ owner }) => ({ environments: await this.list(owner) }),
      "environment/destroy": async ({ id, owner }) => {
        await this.destroy(id, owner);
        return {};
      },
      "environment/start": ({ id, owner }) => this.start(id, owner),
      "lease/renew": ({ id, owner }) => this.renew(id, owner),
    };
  }

  facts(): DriverFacts {
    const { name, title, platform, isolation, lease } = this.provider;
    return {
      protocolVersion: PROTOCOL_VERSION,
      driver: { name, version: DRIVER_VERSION },
      provider: title,
      platforms: [platform],
      isolation,
      capabilities: {
        base: ["template"],
        exec: { liveInput: true },
        workspace: ["inside"],
        folders: false,
        egress: ["open"],
        lease,
        paid: true,
        setup: true,
        disk: false,
        methods: ["environment/start", "lease/renew"],
      },
    };
  }

  async create(id: string, spec: EnvironmentSpec): Promise<Environment> {
    // A repeat with another spec still goes through, to be refused against the first one's claim.
    const key = `${id} ${specDigest(spec)}`;
    const running = this.#creating.get(key);
    if (running) return running;
    const made = this.#create(id, spec).finally(() => this.#creating.delete(key));
    this.#creating.set(key, made);
    return made;
  }

  async #create(id: string, spec: EnvironmentSpec): Promise<Environment> {
    refuseUnsupported(spec, this.facts());
    const { provider } = this;
    const leaseSeconds = spec.lease?.seconds as number;
    if (leaseSeconds > provider.longestLeaseSeconds) {
      const most = provider.longestLeaseSeconds;
      throw refused("lease.seconds", `${provider.title} keeps ${most} seconds at most`);
    }
    const size = provider.size(spec.resources);
    const want = asked(spec);
    const facts: Facts = {
      id,
      owner: spec.labels.owner,
      specDigest: specDigest(spec),
      platform: provider.platform,
      isolation: provider.isolation,
      size,
      egress: want.egress,
      workspace: want.workspace,
      labels: spec.labels,
      leaseSeconds,
    };
    const claim = { id, owner: facts.owner, digest: facts.specDigest };
    const holder = await this.#ledger.claim(claim);
    if (holder.owner !== facts.owner) throw refused("id", "another owner has this id");
    await this.#refuseDestroyed(id);
    if (holder.digest !== facts.specDigest) throw refused("id", "this id has a different spec");
    try {
      const found = await this.#make(facts, spec.base.template as string, size);
      if ((await this.#ledger.marked(id, "destroyed")) !== undefined) {
        // Destroy marks first and looks second, so one of the two always sees the other.
        await this.#remove(found);
      }
      await this.#refuseDestroyed(id);
      await this.#prepare(facts, found.handle, spec);
    } catch (error) {
      await this.#refuseDestroyed(id);
      throw error;
    }
    return this.get(id);
  }

  async #refuseDestroyed(id: string): Promise<void> {
    if ((await this.#ledger.marked(id, "destroyed")) !== undefined) {
      throw refused("id", "this environment was destroyed, and its id is not used again");
    }
  }

  async #make(facts: Facts, template: string, size: Size): Promise<Found> {
    const { id, owner, leaseSeconds } = facts;
    const made = (await this.#ledger.marked(id, "made")) !== undefined;
    const found = await this.#find(id, owner);
    if (found) return found;
    if (made) throw providerFailed("the machine was removed outside this driver", false);
    const created = await this.provider.create({
      // The digest is in it too: a provider keeps a key for a day, whatever became of its machine.
      key: `workenv-${sha256(`${owner} ${id} ${facts.specDigest}`).slice(0, 48)}`,
      template,
      size,
      leaseSeconds,
      tags: tagsOf(facts),
    });
    await this.#ledger.mark(id, "made", created.handle);
    return created;
  }

  /** The machine of an id: by the name its create noted, or among the owner's when that note is another computer's or was never written. */
  async #find(id: string, owner?: string): Promise<Found | undefined> {
    const handle = await this.#ledger.marked(id, "made");
    if (handle) return this.provider.inspect(handle);
    const holder = owner ?? (await this.#ledger.read(id))?.owner;
    if (holder === undefined) return undefined;
    const all = await this.provider.list(OWNER, sha256(holder));
    const found = all.find((one) => factsOf(one)?.id === id);
    if (found) await this.#ledger.mark(id, "made", found.handle);
    return found;
  }

  async #prepare({ id, workspace, leaseSeconds }: Facts, handle: string, spec: EnvironmentSpec) {
    const failed = await this.#ledger.marked(id, "failed");
    if (failed !== undefined) throw new EnvironmentError(JSON.parse(failed));
    if ((await this.#ledger.marked(id, "ready")) !== undefined) return;
    await this.#keepLease(id, handle, leaseSeconds);
    await this.#firstCommand(handle, workspace.path);
    if (spec.setup?.length) await this.#setup(id, handle, workspace.path, spec.setup);
    await this.#ledger.mark(id, "ready");
  }

  /** For a provider that keeps no lease: the program inside does, and the ledger tells when it ends. */
  async #keepLease(id: string, handle: string, seconds: number): Promise<void> {
    if (this.provider.lease !== "environment") return;
    const { code, stderr } = await keepLeaseInside(this.provider, handle, seconds);
    if (code !== 0) throw providerFailed(`the lease inside: ${stderr.trim()}`, true);
    await this.#ledger.setLeaseEnd(id, after(seconds));
  }

  async #firstCommand(handle: string, path: string): Promise<void> {
    const words = ["/bin/sh", "-c", FIRST_COMMAND, "workenv", path];
    const { code, stderr } = await runInside(this.provider, handle, { words, mark: mark() });
    if (code !== 0) throw providerFailed(`the first command: ${stderr.trim()}`, true);
  }

  async #setup(id: string, handle: string, workspace: string, commands: readonly string[]) {
    if (!(await this.#ledger.mark(id, "setup", String(process.pid)))) {
      const holder = Number(await this.#ledger.marked(id, "setup"));
      if (holder !== process.pid && alive(holder)) {
        throw providerFailed("another process is running its setup", true);
      }
      await this.#fail(id, { kind: "provider", message: "its setup was cut short", retry: false });
    }
    for (const command of commands) {
      const words = ["/bin/sh", "-c", command];
      const { code, stderr } = await runInside(this.provider, handle, {
        words,
        mark: mark(),
        workspace,
      });
      if ((await this.#ownCode(id, code)) === 0) continue;
      const message = `${command} ended with ${code}: ${stderr.trim().slice(-500)}`;
      await this.#fail(id, { kind: "spec", field: "setup", message });
    }
  }

  async #fail(id: string, failure: Failure): Promise<never> {
    await this.#ledger.mark(id, "failed", JSON.stringify(failure));
    throw new EnvironmentError(failure);
  }

  async #environment(found: Found): Promise<Environment | undefined> {
    const facts = factsOf(found);
    if (!facts) return undefined;
    const { leaseSeconds: _, ...given } = facts;
    const { id } = facts;
    const failed = await this.#ledger.marked(id, "failed");
    // Another computer's ledger has no such id, and there a running machine is all it can tell.
    const known = (await this.#ledger.read(id)) !== undefined;
    const ready = !known || (await this.#ledger.marked(id, "ready")) !== undefined;
    const leaseEndsAt = (await this.#ledger.leaseEnd(id)) ?? found.endsAt;
    const over = found.running && this.#leaseOver(leaseEndsAt);
    if (over && !this.#starting.has(id)) await this.provider.stop?.(found.handle);
    let state: Environment["state"] = "creating";
    if (failed !== undefined) state = "failed";
    else if (!found.running || over) state = "stopped";
    else if (ready) state = "ready";
    return {
      ...given,
      ...(found.size && { size: found.size }),
      state,
      ...(leaseEndsAt && { leaseEndsAt }),
      ...(failed !== undefined && { failure: JSON.parse(failed) }),
    };
  }

  /** Whether a lease kept inside ran out while the provider still shows its machine awake. */
  #leaseOver(leaseEndsAt: string | undefined, lag = 0): boolean {
    if (this.provider.lease !== "environment" || !leaseEndsAt) return false;
    return Date.parse(leaseEndsAt) - lag <= Date.now();
  }

  async get(id: string): Promise<Environment> {
    await this.#refuseDestroyed(id);
    const found = await this.#find(id);
    const environment = found && (await this.#environment(found));
    if (!environment) throw refused("id", "no such environment");
    return environment;
  }

  async list(owner: string): Promise<Environment[]> {
    return this.#told(owner, await this.provider.list(OWNER, sha256(owner)));
  }

  /** The whole account: the owner's environments, and of every other machine only its name and whether it runs. */
  async account(owner: string): Promise<Account> {
    const mine = sha256(owner);
    const all = await this.provider.all();
    return {
      environments: await this.#told(
        owner,
        all.filter(({ tags }) => tags[OWNER] === mine),
      ),
      others: all
        .filter(({ tags }) => tags[OWNER] !== mine)
        .map(({ handle, running }) => ({ handle, running })),
    };
  }

  async #told(owner: string, tagged: readonly Found[]): Promise<Environment[]> {
    const all = [...tagged, ...(await this.#unlisted(owner, tagged))];
    const listed = await Promise.all(
      all.map(async (found) => {
        const facts = factsOf(found);
        if (facts?.owner !== owner) return undefined;
        // Left by a create that was killed while its environment was being destroyed.
        if ((await this.#ledger.marked(facts.id, "destroyed")) !== undefined) {
          await this.#remove(found);
          return undefined;
        }
        return this.#environment(found);
      }),
    );
    return listed.filter((one) => one !== undefined);
  }

  /** Machines this ledger knows by name and the provider's list leaves out: E2B lists a new one only some moments after it made it. */
  async #unlisted(owner: string, tagged: readonly Found[]): Promise<Found[]> {
    const listed = new Set(tagged.map(({ handle }) => handle));
    const claims = await this.#ledger.claimsOf(owner);
    const found = await Promise.all(
      claims.map(async ({ id }) => {
        if ((await this.#ledger.marked(id, "destroyed")) !== undefined) return undefined;
        const handle = await this.#ledger.marked(id, "made");
        return handle && !listed.has(handle) ? this.provider.inspect(handle) : undefined;
      }),
    );
    return found.filter((one) => one !== undefined);
  }

  async destroy(id: string, owner: string): Promise<void> {
    // An id nobody used is taken too, so that a create still on its way finds it destroyed.
    const holder = await this.#ledger.claim({ id, owner, digest: "" });
    if (holder.owner !== owner) throw refused("owner", "this environment has another owner");
    await this.#ledger.mark(id, "destroyed");
    const found = await this.#find(id, owner);
    if (found) await this.#remove(found);
  }

  async #remove({ handle }: Found): Promise<void> {
    await this.provider.remove(handle);
    await this.provider.forget?.(handle);
  }

  async #owned(id: string, owner: string): Promise<{ found: Found; facts: Facts }> {
    await this.#refuseDestroyed(id);
    const found = await this.#find(id, owner);
    const facts = found && factsOf(found);
    if (!facts) throw refused("id", "no such environment");
    if (facts.owner !== owner) throw refused("owner", "this environment has another owner");
    return { found, facts };
  }

  /**
   * Starts a stopped environment again with its files, and its lease anew. A running one is left as it is.
   * An orchestrator that calls this in its own process may give another lease than the one asked at create.
   */
  async start(id: string, owner: string, seconds?: number): Promise<Environment> {
    const { found, facts } = await this.#owned(id, owner);
    const { state } = await this.get(id);
    if (state === "ready") return this.get(id);
    if (state !== "stopped") throw refused("id", "this environment was never ready");
    const lease = seconds ?? facts.leaseSeconds;
    this.#starting.add(id);
    try {
      await this.provider.start(found.handle, lease);
      await this.#keepLease(id, found.handle, lease);
      await this.#firstCommand(found.handle, facts.workspace.path);
    } catch (error) {
      await this.#refuseDestroyed(id);
      throw error;
    } finally {
      this.#starting.delete(id);
    }
    return this.get(id);
  }

  async renew(id: string, owner: string, seconds?: number): Promise<Environment> {
    const { found, facts } = await this.#owned(id, owner);
    if ((await this.get(id)).state === "stopped") {
      throw refused("id", "this environment has stopped");
    }
    const lease = seconds ?? facts.leaseSeconds;
    await this.provider.renew(found.handle, lease);
    await this.#keepLease(id, found.handle, lease);
    return this.get(id);
  }

  /** Runs one command inside. It throws when the command could not start; `ended` rejects when its environment went away. */
  async exec(
    id: string,
    words: readonly string[],
    values: Readonly<Record<string, string>> = {},
  ): Promise<Running> {
    await this.#refuseDestroyed(id);
    const handle = await this.#ledger.marked(id, "made");
    if (!handle) throw refused("id", "no such environment");
    const lease = await this.#ledger.leaseEnd(id);
    if (this.#leaseOver(lease)) throw providerFailed("the environment has stopped", false);
    const of = mark();
    const workspace = await this.#workspace(id, handle);
    let stream: Stream;
    try {
      stream = await startInside(this.provider, handle, { words, values, mark: of, workspace });
    } catch (error) {
      throw await this.#why(id, handle, error);
    }
    const stop = async () => {
      const ending = () => endMarked(this.provider, handle, of).catch(() => false);
      // The provider may still have been starting it.
      if (!(await ending())) await ending();
      stream.drop();
    };
    const ended = stream.ended.then(
      (code) => this.#ownCode(id, code),
      async (error: unknown) => {
        throw await this.#why(id, handle, error);
      },
    );
    ended.catch(() => {});
    return { ...stream, ended, stop };
  }

  async #workspace(id: string, handle: string): Promise<string> {
    let path = this.#workspaces.get(id);
    if (path === undefined) {
      const found = await this.provider.inspect(handle);
      const facts = found && factsOf(found);
      if (!facts) throw refused("id", "no such environment");
      path = facts.workspace.path;
      this.#workspaces.set(id, path);
    }
    return path;
  }

  /** A command's own code, unless the end of its lease ended it, which is its environment's end. */
  async #ownCode(id: string, code: number): Promise<number> {
    if (code === KILLED && this.#leaseOver(await this.#ledger.leaseEnd(id), LEASE_LAG_MS)) {
      throw providerFailed("the environment has stopped", false);
    }
    return code;
  }

  /** What a lost stream means: the environment's own end, or what the provider told. */
  async #why(id: string, handle: string, error: unknown): Promise<unknown> {
    if ((await this.#ledger.marked(id, "destroyed")) !== undefined) {
      return refused("id", "this environment was destroyed");
    }
    const found = await this.provider.inspect(handle).catch(() => "unknown" as const);
    if (found === undefined) return refused("id", "no such environment");
    const over = this.#leaseOver(await this.#ledger.leaseEnd(id));
    if (over || (found !== "unknown" && !found.running)) {
      return providerFailed("the environment has stopped", false);
    }
    // What the network itself throws has no name of ours, and a new try can get through.
    return error instanceof EnvironmentError
      ? error
      : providerFailed("the connection was lost", true);
  }
}

const mark = () => randomBytes(16).toString("hex");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
