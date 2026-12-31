import { afterAll, describe, expect, it } from "vitest";
import { CloudConnectionStore } from "./cloudConnectionStore";
import { CloudSpendingStore, type MachinePrice } from "./cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "./db";

// Formal verification (bounded check), intent: INF-23026's approved design - "With the
// limit on the provider, all its projects' sandboxes never cost more in a month than that limit, by
// list prices" - and INF-18980's goal, "spending and lease renewals never pass the person's limits".
// Rule: whatever order machines are started, renewed, stopped early, closed or left alone in, and
// whatever the person sets meanwhile, what an account's machines can cost in a calendar month never
// passes the limit that stood when the last of that cost was allowed.
// Bound: every order of up to 5 of the steps below, on two machines of one account and the real
// store, from an ordinary day and from the last hour of a month.
// Not reached: a provider that charges more than its published price or runs a machine past its
// lease, and a computer whose clock is set back. The lease itself is checked where it is given
// (src/core/environments/cloudMachines.bounded.test.ts).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Dear enough that a few hours reach the limit, with a cost while stopped as Agent37 has. */
const PRICE: MachinePrice = { hour: 1, afterLease: 0.8 };
const LIMIT = 3;
/** The longest a stopped machine is kept, and what one hour of that costs at most. */
const KEPT = 14 * DAY;
const STOPPED_HOUR = PRICE.afterLease / (KEPT / HOUR);

type Machine = { runs: [number, number][]; gone?: number };

/** What the provider bills: the machines as it sees them, told only what the store let through. */
class Bill {
  now: number;
  leaseMs = HOUR;
  limitUsd = LIMIT;
  readonly machines: Record<string, Machine> = { a: { runs: [] }, b: { runs: [] } };

  constructor(from: number) {
    this.now = from;
  }

  running(name: string): boolean {
    const last = this.machines[name]?.runs.at(-1);
    return last !== undefined && last[1] > this.now;
  }

  /** The cost in the month that starts at `from`, were nothing asked of the provider again. */
  cost(from: number, until: number): number {
    const within = (start: number, end: number) =>
      Math.max(0, Math.min(end, until) - Math.max(start, from)) / HOUR;
    let total = 0;
    for (const { runs, gone } of Object.values(this.machines)) {
      runs.forEach(([start, end], index) => {
        const stopped = Math.min(
          end + KEPT,
          runs[index + 1]?.[0] ?? gone ?? Number.MAX_SAFE_INTEGER,
        );
        total += within(start, end) * PRICE.hour + within(end, stopped) * STOPPED_HOUR;
      });
    }
    return total;
  }
}

type World = { bill: Bill; accounts: CloudConnectionStore; store: CloudSpendingStore };
const set = ({ bill, accounts }: World) =>
  accounts.setLimits("e2b", {
    limitUsd: bill.limitUsd,
    leaseMinutes: (bill.leaseMs / 60_000) as 15 | 30 | 60,
  });

/** Starts the machine or renews its lease, as the store allows. */
const run =
  (name: string) =>
  ({ bill, store }: World) => {
    const machine = bill.machines[name] as Machine;
    if (machine.gone !== undefined) return;
    if (!store.reserve("e2b", name, PRICE, bill.leaseMs).ok) return;
    const until = bill.now + bill.leaseMs;
    const last = machine.runs.at(-1);
    if (last && last[1] > bill.now) last[1] = Math.max(last[1], until);
    else machine.runs.push([bill.now, until]);
  };

const STEPS: Record<string, (world: World) => void> = {
  "run a": run("a"),
  "run b": run("b"),
  "a stops early": ({ bill, store }) => {
    if (!bill.running("a")) return;
    (bill.machines.a as Machine).runs.at(-1)?.splice(1, 1, bill.now);
    store.settle("a", bill.now);
  },
  "a is closed": ({ bill, store }) => {
    const machine = bill.machines.a as Machine;
    if (!machine.runs.length || machine.gone !== undefined) return;
    const last = machine.runs.at(-1) as [number, number];
    last[1] = Math.min(last[1], bill.now);
    machine.gone = bill.now;
    store.ended("a");
  },
  "40 minutes pass": ({ bill }) => {
    bill.now += 40 * 60_000;
  },
  "9 days pass": ({ bill }) => {
    bill.now += 9 * DAY;
  },
  "the person asks for less": (world) => {
    world.bill.limitUsd = 1.6;
    world.bill.leaseMs = HOUR / 2;
    set(world);
  },
};

const STARTS = {
  "an ordinary day": new Date(2026, 5, 10, 9).getTime(),
  "the last hour of a month": new Date(2026, 5, 30, 23, 15).getTime(),
};
const MONTHS = [5, 6, 7].map((month) => [
  new Date(2026, month, 1).getTime(),
  new Date(2026, month + 1, 1).getTime(),
]) as [number, number][];

function* orders(length: number): Generator<string[]> {
  if (length === 0) return void (yield []);
  for (const rest of orders(length - 1))
    for (const step of Object.keys(STEPS)) yield [...rest, step];
}

describe("an account's limit at a cloud provider", () => {
  const db: AppDatabase = openInMemoryDatabase();
  afterAll(() => db.close());

  it.each(Object.entries(STARTS))("is never passed in any order from %s", (_, from) => {
    let checked = 0;
    let refused = 0;
    for (const order of orders(5)) {
      db.exec("DELETE FROM cloud_spending; DELETE FROM cloud_connections");
      const bill = new Bill(from);
      const store = new CloudSpendingStore(db, () => bill.now);
      const accounts = new CloudConnectionStore(db);
      accounts.add({ id: "e2b", provider: "e2b", ref: "kept" });
      const world = { bill, accounts, store };
      set(world);
      for (const name of order) {
        const before = MONTHS.map(([start, end]) => bill.cost(start, end));
        const ran = JSON.stringify(bill.machines);
        STEPS[name]?.(world);
        if (name.startsWith("run")) {
          if (JSON.stringify(bill.machines) === ran) refused++;
          MONTHS.forEach(([start, end], index) => {
            const cost = bill.cost(start, end);
            if (cost <= (before[index] as number)) return;
            expect(cost, order.join(", ")).toBeLessThanOrEqual(bill.limitUsd + 1e-9);
          });
        }
        checked++;
      }
    }
    expect(checked).toBe(5 * 7 ** 5);
    expect(refused).toBeGreaterThan(1000);
  });
});
