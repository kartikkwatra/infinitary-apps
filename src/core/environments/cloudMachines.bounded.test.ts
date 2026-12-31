import { afterAll, describe, expect, it } from "vitest";
import { MemoryCloud } from "../../../tests/worker-environments/memoryCloud";
import { CloudDriver, type Running } from "../../../worker-environments/drivers/cloud/driver.ts";
import { EnvironmentError, providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { CloudConnectionStore } from "../storage/cloudConnectionStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { CloudMachines } from "./cloudMachines";

// Formal verification (bounded check), intent: INF-18980's goal - "spending and lease
// renewals never pass the person's limits", "nothing keeps billing after a task closes" - and
// INF-23026's design, by which the limit and the lease are the account's.
// Rules: 1. A machine is never given longer than the lease the person has set. 2. With no command
// running, it stops at the latest one lease after the crewmate last worked in it, or the app started
// it to read what is inside. 3. What it was given never costs more than the limit the person has
// set. 4. Once closed, no machine is left.
// Bound: every order of up to 4 of the steps below after a first command, on one task and the real
// driver, store and machines, over a provider kept in memory whose clock is the test's.
// Not reached: a provider whose own clock runs slow, a request that takes longer than ten minutes to
// arrive, and more than one task at a time (src/core/storage/cloudSpending.bounded.test.ts has two).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date(2026, 5, 10, 9).getTime();
/** Two leases of half an hour and a half fit, at a dollar an hour. */
const LIMIT = 1.25;
const ID = "task-1a2b3c4d";
const ACCOUNT = "e2b";

/** A clock that runs what is due, in order. */
class Clock {
  at = START;
  #due: { at: number; run: () => void }[] = [];
  now = () => this.at;
  later = (ms: number, run: () => void) => {
    const one = { at: this.at + ms, run };
    this.#due.push(one);
    return () => {
      this.#due = this.#due.filter((other) => other !== one);
    };
  };
  clear() {
    this.#due = [];
  }
  async pass(ms: number, each: () => void): Promise<void> {
    const until = this.at + ms;
    for (;;) {
      const next = this.#due.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.#due = this.#due.filter((other) => other !== next);
      this.at = Math.max(this.at, next.at);
      each();
      next.run();
      await settled();
    }
    this.at = until;
    each();
  }
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

type Given = { from: number; until: number };

class World {
  readonly clock = new Clock();
  readonly cloud = new MemoryCloud(this.clock.now);
  readonly accounts: CloudConnectionStore;
  readonly store: CloudSpendingStore;
  readonly given: Given[] = [];
  machines: CloudMachines;
  leaseMinutes: 15 | 30 = 30;
  limitUsd = LIMIT;
  refusing = false;
  closed = false;
  /** When a command last ran, and whether one runs now. */
  workedAt = START;
  long: (() => void) | undefined;
  broken: string[] = [];

  constructor(db: AppDatabase) {
    db.exec("DELETE FROM cloud_spending; DELETE FROM cloud_connections");
    this.accounts = new CloudConnectionStore(db);
    this.accounts.add({ id: ACCOUNT, provider: "e2b", ref: "kept" });
    this.store = new CloudSpendingStore(db, this.clock.now);
    this.set();
    this.cloud.granting = (seconds) => {
      if (this.refusing) throw providerFailed("no more now", false);
      const now = this.clock.at;
      if (seconds > this.leaseMinutes * 60) this.broken.push(`${seconds} s given`);
      const last = this.given.at(-1);
      if (last && last.until > now) last.until = now;
      this.given.push({ from: now, until: now + seconds * 1000 });
      const cost = this.given.reduce((sum, { from, until }) => sum + (until - from) / HOUR, 0);
      if (cost > this.limitUsd + 1e-9) this.broken.push(`$${cost} of $${this.limitUsd}`);
    };
    this.machines = this.make();
  }

  set() {
    const { limitUsd, leaseMinutes } = this;
    this.accounts.setLimits(ACCOUNT, { limitUsd, leaseMinutes });
  }

  make(): CloudMachines {
    const driver = new CloudDriver(this.cloud.provider("app"), this.cloud.ledger());
    const exec = driver.exec.bind(driver);
    // A long command goes on until it is let go.
    driver.exec = async (...given) => {
      const running = await exec(...given);
      if (!this.starting) return running;
      const ended = new Promise<number>((resolve) => {
        this.long = () => resolve(0);
      });
      return { ...running, ended };
    };
    return new CloudMachines({
      driver,
      spending: this.store,
      connection: ACCOUNT,
      refusal: () => undefined,
      leaseMinutes: () => this.leaseMinutes,
      hooks: { woke: async () => {}, rest: async () => {}, works: async () => {} },
      now: this.clock.now,
      later: this.clock.later,
    });
  }
  starting = false;

  running(): boolean {
    return [...this.cloud.machines.values()].some(
      ({ running, endsAt }) => running && Date.parse(endsAt ?? "") > this.clock.at,
    );
  }

  look = () => {
    if (this.long) this.workedAt = this.clock.at;
    // A lease already given runs out as it was given, whatever the person sets meanwhile.
    if (this.running() && this.clock.at - this.workedAt > 30 * MINUTE)
      this.broken.push(
        `ran ${(this.clock.at - this.workedAt) / MINUTE} minutes after its last work`,
      );
  };

  async command(long = false): Promise<void> {
    if (this.closed) return;
    this.starting = long;
    let running: Running | undefined;
    try {
      running = await this.machines.work(ID, ["true"]);
    } catch (error) {
      // Refused, or stopped under it; any other error is this test's own.
      if (!(error instanceof EnvironmentError)) throw error;
    }
    this.starting = false;
    if (!running) return;
    this.workedAt = this.clock.at;
    await settled();
  }
}
const STEPS: Record<string, (world: World) => Promise<void> | void> = {
  "a command": (world) => world.command(),
  "a long command starts": (world) => (world.long ? undefined : world.command(true)),
  "it ends": async (world) => {
    if (!world.long) return;
    world.long();
    world.long = undefined;
    world.workedAt = world.clock.at;
    await settled();
  },
  "the app reads what is inside": async (world) => {
    if (world.closed) return;
    const before = world.running();
    await world.machines.look(ID, ["true"]).catch((error: unknown) => {
      if (!(error instanceof EnvironmentError)) throw error;
    });
    // A stopped machine starts for it, for one lease. A running one earns nothing by it.
    if (!before && world.running()) world.workedAt = world.clock.at;
  },
  "10 minutes pass": (world) => world.clock.pass(10 * MINUTE, world.look),
  "25 minutes pass": (world) => world.clock.pass(25 * MINUTE, world.look),
  "the person asks for less": (world) => {
    world.leaseMinutes = 15;
    world.limitUsd = 0.8;
    world.set();
  },
  "the provider refuses from now on": (world) => {
    world.refusing = true;
  },
  "the app starts again": (world) => {
    world.machines.dispose();
    world.clock.clear();
    // Its commands end with it.
    world.long = undefined;
    world.machines = world.make();
  },
  "the task closes": async (world) => {
    await world.machines.handlers()["environment/destroy"]?.({ id: ID, owner: "app" });
    world.closed = true;
    world.long = undefined;
  },
};

function* orders(length: number): Generator<string[]> {
  if (length === 0) return void (yield []);
  for (const rest of orders(length - 1))
    for (const step of Object.keys(STEPS)) yield [...rest, step];
}

describe("a task's machine at a cloud provider", () => {
  const db: AppDatabase = openInMemoryDatabase();
  afterAll(() => db.close());

  it("never passes the person's lease or limit, in any order", { timeout: 300_000 }, async () => {
    const seen = { orders: 0, grants: 0 };
    for (const order of orders(4)) {
      const world = new World(db);
      await world.machines.handlers()["environment/create"]?.({
        id: ID,
        spec: {
          base: { template: "base" },
          network: { egress: "open" },
          lease: { seconds: 1800 },
          workspace: { mode: "inside", path: "/work" },
          labels: { owner: "app" },
        },
      });
      await world.command();
      for (const name of order) {
        await STEPS[name]?.(world);
        world.look();
      }
      // Left alone, whatever runs stops within a lease.
      world.long?.();
      world.long = undefined;
      await settled();
      await world.clock.pass(HOUR, world.look);
      expect(world.broken, order.join(", ")).toEqual([]);
      expect(world.running(), order.join(", ")).toBe(false);
      if (world.closed) expect(world.cloud.machines.size, order.join(", ")).toBe(0);
      seen.orders++;
      seen.grants += world.given.length;
      world.machines.dispose();
    }
    expect(seen.orders).toBe(10 ** 4);
    // The steps reach renewals and starts, not only the first lease.
    expect(seen.grants).toBeGreaterThan(seen.orders);
  });
});
