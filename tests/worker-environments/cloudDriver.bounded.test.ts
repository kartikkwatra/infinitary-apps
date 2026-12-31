import { describe, expect, it } from "vitest";
import { CloudDriver } from "../../worker-environments/drivers/cloud/driver.ts";
import { EnvironmentError, type EnvironmentSpec } from "../../worker-environments/lib/protocol.ts";
import { everyOrder } from "../helpers/everyOrder";
import { MemoryCloud } from "./memoryCloud";

/**
 * Intent: "Destroy and lease expiry are proven, so nothing keeps billing
 * after a task closes" (INF-18980), and the standard's rules 1, 3 and 5
 * (worker-environments/README.md, "The six rules") for machines a provider
 * bills for.
 *
 * Bounded checks on the real driver. Each actor is a driver process of its
 * own; they share one account and one ledger, and wait before every operation
 * on either, and again before a new machine's name arrives.
 */

const ID = "task-1";
const SPEC: EnvironmentSpec = {
  base: { template: "base" },
  network: { egress: "open" },
  lease: { seconds: 60 },
  labels: { owner: "mine" },
};
const THEIRS: EnvironmentSpec = { ...SPEC, labels: { owner: "theirs" } };

type Act = (driver: CloudDriver) => Promise<unknown>;
const create =
  (spec: EnvironmentSpec): Act =>
  (driver) =>
    driver.create(ID, spec);
const destroy =
  (owner: string): Act =>
  (driver) =>
    driver.destroy(ID, owner);

type Ended = { value?: unknown; kind?: string; refusedAs?: string | undefined };

async function ended(act: Promise<unknown>): Promise<Ended> {
  try {
    return { value: await act };
  } catch (error) {
    if (!(error instanceof EnvironmentError)) throw error;
    return { kind: error.failure.kind, refusedAs: error.failure.field };
  }
}

const driverOf = (cloud: MemoryCloud, by = "alone") =>
  new CloudDriver(cloud.provider(by), cloud.ledger());

/** The account's machines beside the id under test, which must come through every order. */
async function withNeighbours(): Promise<MemoryCloud> {
  const cloud = new MemoryCloud();
  await driverOf(cloud).create("neighbour", SPEC);
  await driverOf(cloud).create("theirs", THEIRS);
  cloud.events.length = 0;
  return cloud;
}
const NEIGHBOURS = 2;

function together(
  acts: Record<string, Act>,
  check: (cloud: MemoryCloud, ends: Record<string, Ended>) => void | Promise<void>,
  before?: Act,
): Promise<number> {
  return everyOrder({ switches: 2 }, async (step) => {
    const cloud = await withNeighbours();
    await before?.(driverOf(cloud));
    const entries = Object.entries(acts).map(async ([actor, act]) => {
      const wait = () => step(actor);
      const driver = new CloudDriver(cloud.provider(actor, wait), cloud.ledger(wait));
      return [actor, await ended(act(driver))] as const;
    });
    await check(cloud, Object.fromEntries(await Promise.all(entries)));
    expect(cloud.machines.get("m1")?.running, "the owner's other machine").toBe(true);
    expect(cloud.machines.get("m2")?.running, "another owner's machine").toBe(true);
  });
}

describe("the cloud driver, in every order", () => {
  it("buys one machine for two creates of one id", async () => {
    const orders = await together(
      { first: create(SPEC), second: create(SPEC) },
      (cloud, { first, second }) => {
        expect(cloud.bought).toBe(NEIGHBOURS + 1);
        expect(first?.value).toMatchObject({ id: ID, owner: "mine", state: "ready" });
        expect(second?.value).toEqual(first?.value);
      },
    );
    expect(orders).toBeGreaterThan(100);
  });

  it("leaves no machine of an id destroyed while it was being created", async () => {
    await together({ first: create(SPEC), second: destroy("mine") }, async (cloud, { second }) => {
      expect(second).toEqual({ value: undefined });
      expect(cloud.machines.size).toBe(NEIGHBOURS);
      const { bought } = cloud;
      const later = await ended(driverOf(cloud).create(ID, SPEC));
      expect(later).toEqual({ kind: "spec", refusedAs: "id" });
      expect(cloud.bought).toBe(bought);
    });
  });

  it("leaves no machine of an id destroyed while it was being started again", async () => {
    await together(
      { first: (driver) => driver.start(ID, "mine"), second: destroy("mine") },
      (cloud, { second }) => {
        expect(second).toEqual({ value: undefined });
        expect(cloud.machines.size).toBe(NEIGHBOURS);
      },
      create(SPEC),
    );
  });

  // Found at E2B: its list left a machine out for the first moments after it was made.
  it("lists the owner's machine that its provider's own list still leaves out, and no other", async () => {
    const cloud = await withNeighbours();
    await driverOf(cloud).create(ID, SPEC);
    for (const handle of cloud.machines.keys()) cloud.unlisted.add(handle);
    const ids = async () => (await driverOf(cloud).list("mine")).map(({ id }) => id).sort();
    expect(await ids()).toEqual(["neighbour", ID]);
    await driverOf(cloud).destroy(ID, "mine");
    expect(await ids()).toEqual(["neighbour"]);
  });

  it("removes, starts and renews nothing for a caller that is not the owner", async () => {
    const others: Act[] = [
      destroy("theirs"),
      (driver) => driver.start(ID, "theirs"),
      (driver) => driver.renew(ID, "theirs"),
    ];
    for (const other of others) {
      const cloud = await withNeighbours();
      await driverOf(cloud).create(ID, SPEC);
      const machine = cloud.machines.get("m3");
      expect(await ended(other(driverOf(cloud)))).toEqual({ kind: "spec", refusedAs: "owner" });
      expect(machine).toMatchObject({ running: true, leases: 1 });
      expect(cloud.machines.size).toBe(NEIGHBOURS + 1);
    }
  });
});

/** Runs `act` in a driver process that is killed before its step number `after`. */
async function killed(cloud: MemoryCloud, act: Act, after: number): Promise<boolean> {
  let left = after;
  let cut = () => {};
  const dead = new Promise<"killed">((resolve) => {
    cut = () => resolve("killed");
  });
  const wait = (): Promise<void> => {
    if (left-- > 0) return Promise.resolve();
    cut();
    return new Promise(() => {});
  };
  const driver = new CloudDriver(cloud.provider("killed", wait), cloud.ledger(wait));
  return (await Promise.race([act(driver), dead])) === "killed";
}

describe("the cloud driver, killed before any of its steps", () => {
  async function everyCut(act: Act, check: (cloud: MemoryCloud) => Promise<void>) {
    let cuts = 0;
    for (; ; cuts++) {
      const cloud = await withNeighbours();
      const wasKilled = await killed(cloud, act, cuts);
      await check(cloud);
      if (!wasKilled) break;
    }
    expect(cuts).toBeGreaterThan(5);
  }

  it("goes on with the machine it bought, and buys no other", async () => {
    await everyCut(create(SPEC), async (cloud) => {
      const again = await driverOf(cloud).create(ID, SPEC);
      expect(again).toMatchObject({ id: ID, state: "ready" });
      expect(cloud.bought).toBe(NEIGHBOURS + 1);
    });
  });

  it("removes the machine a cut create left, though its name was never written down", async () => {
    await everyCut(create(SPEC), async (cloud) => {
      await driverOf(cloud).destroy(ID, "mine");
      expect(cloud.machines.size).toBe(NEIGHBOURS);
    });
  });

  it("removes on the next list what a cut destroy left", async () => {
    await everyCut(
      async (driver) => {
        await driver.create(ID, SPEC);
        await driver.destroy(ID, "mine");
      },
      async (cloud) => {
        const destroyed = cloud.marks.has(`destroyed ${ID}`);
        const listed = await driverOf(cloud).list("mine");
        expect(listed.some(({ id }) => id === ID)).toBe(!destroyed && cloud.bought > NEIGHBOURS);
        if (destroyed) expect(cloud.machines.size).toBe(NEIGHBOURS);
      },
    );
  });
});
