import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MemoryCloud } from "../../../tests/worker-environments/memoryCloud";
import { EnvironmentError } from "../../../worker-environments/lib/protocol.ts";
import { SaidError } from "../../shared/i18n/saidError";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import type { CloudHosts } from "./cloudDriver";
import { type CloudSandboxes, cloudSandboxes } from "./cloudSandboxes";
import { taskOfEnvironment } from "./environmentId";
import { TaskEnvironments } from "./taskEnvironments";

// Formal verification (bounded check), intent: INF-23026's approved design.
// Rules: 1. "A project's code goes only to a connected provider that is not paused and serves it by
// Use on. A yes the captain clicked must also name that provider." 2. "With the limit on the
// provider, all its projects' sandboxes never cost more in a month than that limit, by list prices."
// 3. "A removed provider leaves no sandbox and no key behind."
// Bound: every order of up to 5 of the steps below, on two projects with a task each and accounts at
// two providers, with the real choice, stores, driver, machines and Remove, over providers kept in
// memory. Not reached: a machine that holds work, and so one that stays because it could not come
// home (cloudTask.integration.test.ts), two steps at one moment (cloudIntegration.test.ts has two
// Removes, and a start during one), a month's turn (cloudSpending.bounded.test.ts), and a second
// account of one provider.

const accounts = vi.hoisted(() => ({ now: new Map<string, unknown>() }));
vi.mock("../../../worker-environments/drivers/cloud/providers.ts", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../../worker-environments/drivers/cloud/providers.ts")
    >();
  const of = (name: string) => () => (accounts.now.get(name) as MemoryCloud).provider("app");
  return { ...real, PROVIDERS: { e2b: of("e2b"), boat: of("boat"), agent37: of("agent37") } };
});

const MINUTE = 60_000;
const START = new Date(2026, 5, 10, 9).getTime();
/** At a dollar an hour, two machines' half hours fit and a third does not. */
const LIMIT = 1.5;
const LESS = 0.7;

type Name = "e2b" | "boat";
type Task = "shop" | "blog";

class World {
  readonly cloud: CloudSandboxes;
  readonly environments: TaskEnvironments;
  readonly dir = scratchDir("cloud-orders-");
  readonly hosts = new Map<string, CloudHosts>();
  /** Each task's machine, as its own record names it. */
  readonly kept = new Map<Task, { at: string; id: string }>();
  /** What the person has said, kept by the test alone. */
  readonly connected = new Set<Name>();
  readonly paused = new Set<Name>();
  readonly away = new Set<string>();
  readonly yes = new Set<string>();
  readonly limits = new Map<Name, number>();
  readonly keys = new Set<string>();
  broken: string[] = [];
  made = 0;
  refused = 0;

  constructor(db: AppDatabase) {
    db.exec("DELETE FROM cloud_spending; DELETE FROM cloud_connections; DELETE FROM cloud_yes");
    for (const name of ["e2b", "boat", "agent37"])
      accounts.now.set(name, new MemoryCloud(Date.now));
    this.cloud = cloudSandboxes({
      db,
      dataDir: this.dir,
      resourcesDir: ".",
      secrets: {
        shown: () => true,
        registerBroker: () => {},
        forgetHidden: async (ref: string) => this.keys.delete(ref),
      } as never,
      taskOf: (task) => ({ repoId: task, projectId: task, key: task, title: task, open: true }),
      standing: (id, project) =>
        this.connected.has(id as Name)
          ? {
              name: id,
              paused: this.paused.has(id as Name),
              served: project === null || !this.away.has(`${id} ${project}`),
            }
          : undefined,
      environments: () => this.environments,
      changed: () => {},
      log: () => {},
    });
    this.environments = new TaskEnvironments({
      stateDir: this.dir,
      scriptsDir: "worker-environments",
      owner: "this-app",
      folderOf: (task) => join(this.dir, task),
      runsInside: () => true,
      cloud: { ...this.cloud.clouds, hosts: (id) => this.at(id) },
    });
  }

  /** The app's record of a task's machine, which its open writes before the machine is made. */
  record(task: Task): string {
    return join(this.dir, task, "environment.json");
  }

  at(id: string): CloudHosts {
    const hooks = { woke: async () => {}, rest: async () => {}, works: async () => {} };
    const hosts = this.hosts.get(id) ?? this.cloud.clouds.hosts(id, hooks);
    if (!hosts) throw new Error(`No account ${id}`);
    this.hosts.set(id, hosts);
    return hosts;
  }

  /** The driver's own facts, as the provider keeps them on a machine: base64 in numbered parts. */
  projectOf(tags: Record<string, string> = {}): string | undefined {
    const parts = Object.keys(tags).filter((tag) => /-\d+$/.test(tag));
    const facts = Buffer.from(parts.map((tag) => tags[tag]).join(""), "base64url").toString();
    const id = /"id":"((?:shop|blog)-[^"]+)"/.exec(facts)?.[1];
    return id && taskOfEnvironment(id);
  }

  /** The provider's side: which project a machine is for, and whether the person lets its code be there. */
  watch(name: Name): void {
    const account = accounts.now.get(name) as MemoryCloud;
    /** When each machine ran, as the provider bills it: a dollar an hour until its lease or its life ends. */
    const runs: { handle: string; from: number; until: number }[] = [];
    account.granting = (seconds, handle) => {
      const now = Date.now();
      const until = now + seconds * 1000;
      const on = runs.find((run) => run.handle === handle && run.until > now);
      if (on) on.until = until;
      else runs.push({ handle, from: now, until });
      const cost = runs.reduce((sum, run) => sum + (run.until - run.from) / (60 * MINUTE), 0);
      const limit = this.limits.get(name) ?? 0;
      if (cost > limit + 1e-9) this.broken.push(`$${cost} of $${limit} at ${name}`);
    };
    const { events } = account;
    const push = events.push.bind(events);
    events.push = (event) => {
      if (event.did === "remove")
        for (const run of runs)
          if (run.handle === event.handle) run.until = Math.min(run.until, Date.now());
      const project = this.projectOf(account.machines.get(event.handle)?.tags);
      if (event.did === "create" || event.did === "start") {
        this.made++;
        const may =
          this.connected.has(name) &&
          !this.paused.has(name) &&
          !this.away.has(`${name} ${project}`) &&
          this.yes.has(`${name} ${project}`);
        if (!may) this.broken.push(`${project} went to ${name}`);
      }
      return push(event);
    };
  }

  async connect(name: Name): Promise<void> {
    if (this.connected.has(name)) return;
    accounts.now.set(name, new MemoryCloud(Date.now));
    this.watch(name);
    this.limits.set(name, LIMIT);
    this.connected.add(name);
    await this.cloud.add({ provider: name, key: "a key" }, undefined, async () => {
      this.keys.add(name);
      return name;
    });
    this.cloud.setLimits(name, { limitUsd: LIMIT });
  }

  allow(names: readonly Name[], tasks: readonly Task[]): void {
    for (const name of names) for (const task of tasks) this.yes.add(`${name} ${task}`);
    if (names.length) this.cloud.allow(names, tasks);
  }

  /** The task's next command, which makes its machine, starts the one it has, or does neither. */
  async run(task: Task): Promise<void> {
    try {
      const { clouds } = this.cloud;
      const kept = this.kept.get(task);
      if (kept) {
        const refused = clouds.refusal(task, { connection: kept.at, id: kept.id });
        if (refused) throw new SaidError(refused);
        const { state } = await this.at(kept.at).work.get(kept.id);
        if (state === "stopped") await this.at(kept.at).work.start(kept.id);
        return;
      }
      const at = clouds.choose(task);
      const id = `${task}-00000000`;
      mkdirSync(join(this.dir, task), { recursive: true });
      const spec = {
        network: { egress: "open" as const },
        ...this.at(at).spec(),
        workspace: { mode: "inside" as const, path: join(this.dir, task) },
      };
      const record = { runtime: "cloud", connection: at, id, spec };
      // The blog's is lost, so Remove finds its machine only on the account's own list.
      if (task === "shop") writeFileSync(this.record(task), JSON.stringify(record));
      await this.at(at).work.create(id, spec);
      this.kept.set(task, { at, id });
    } catch (error) {
      if (!(error instanceof SaidError || error instanceof EnvironmentError)) throw error;
      this.refused++;
    }
  }
}

/** Each step answers false when it changed nothing: what follows was then checked without it. */
const STEPS: Record<string, (world: World) => unknown> = {
  "boat.dev is connected": (world) => (world.connected.has("boat") ? false : world.connect("boat")),
  "the shop is allowed at every provider": (world) => {
    const names = [...world.connected].filter((name) => !world.yes.has(`${name} shop`));
    if (!names.length) return false;
    world.allow(names, ["shop"]);
  },
  "E2B is paused, or turned on": (world) => {
    if (!world.paused.delete("e2b")) world.paused.add("e2b");
  },
  "E2B stops serving the shop, or serves it": (world) => {
    if (!world.away.delete("e2b shop")) world.away.add("e2b shop");
  },
  "E2B is removed, or connected again": async (world) => {
    if (!world.connected.has("e2b")) return world.connect("e2b");
    await world.cloud.remove("e2b");
    world.connected.delete("e2b");
    world.paused.delete("e2b");
    for (const said of world.yes) if (said.startsWith("e2b ")) world.yes.delete(said);
    if (world.keys.has("e2b")) world.broken.push("a key stayed");
    if ((accounts.now.get("e2b") as MemoryCloud).machines.size) world.broken.push("one stayed");
    world.hosts.delete("e2b");
    for (const [task, { at }] of world.kept)
      if (at === "e2b") {
        world.kept.delete(task);
        if (existsSync(world.record(task))) world.broken.push(`${task} still names one`);
      }
  },
  "the shop works": (world) => world.run("shop"),
  "the blog works": (world) => world.run("blog"),
  "40 minutes pass": (world) => {
    if (!world.kept.size) return false;
    return vi.advanceTimersByTimeAsync(40 * MINUTE);
  },
  "the shop's task closes": async (world) => {
    const kept = world.kept.get("shop");
    if (!kept) return false;
    await world.environments.close("shop");
    world.kept.delete("shop");
  },
  "the person asks for less at E2B": (world) => {
    if (!world.connected.has("e2b") || world.limits.get("e2b") === LESS) return false;
    world.limits.set("e2b", LESS);
    world.cloud.setLimits("e2b", { limitUsd: LESS });
  },
};
const LENGTH = 5;

describe("the accounts a person connected", () => {
  const db: AppDatabase = openInMemoryDatabase();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => vi.useRealTimers());
  afterAll(() => db.close());

  it("take a project's code only as the person allows, and cost no more than each one's limit, in any order", {
    timeout: 300_000,
  }, async () => {
    const seen = { orders: 0, made: 0, refused: 0 };
    const queue: string[][] = Object.keys(STEPS).map((step) => [step]);
    for (let order = queue.pop(); order; order = queue.pop()) {
      vi.setSystemTime(START);
      const world = new World(db);
      await world.connect("e2b");
      world.allow(["e2b"], ["shop", "blog"]);
      let still = false;
      for (const name of order) still = (await STEPS[name]?.(world)) === false;
      expect(world.broken, order.join(", ")).toEqual([]);
      if (!still && order.length < LENGTH)
        for (const step of Object.keys(STEPS)) queue.push([...order, step]);
      seen.orders++;
      seen.made += world.made;
      seen.refused += world.refused;
      world.cloud.dispose();
      await world.environments.dispose();
      for (const hosts of world.hosts.values()) await hosts.close();
    }
    expect(seen.orders).toBeGreaterThan(10_000);
    // The orders reach machines that are made and started, and those that are refused.
    expect(seen.made).toBeGreaterThan(seen.orders / 10);
    expect(seen.refused).toBeGreaterThan(1000);
  });
});
