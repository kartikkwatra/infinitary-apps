import type { LookupAddress } from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patientLookup } from "./addressLookup";

// Bounded check of the name lookup that outlives a DNS server which never
// answers IPv6 (the INA-167 fault: a router did, and merges failed for hours).
// The rules, from the task's goal:
//  1. a name with a usable IPv4 address is answered soon after a quarter
//     second, however long its IPv6 half or any other name's takes;
//  2. a name without one, as on an IPv6-only network, still gets its whole
//     lookup's answer, no later than a quarter second behind Node's own;
//  3. a lookup fails only once its whole lookup failed with no IPv4 answer
//     still due, and with that lookup's error;
//  4. a whole lookup answered in time is the answer, both families in its order.
// Every mix of the answers below is tried for three names asked at once or in turn.
// The lookup is the app's own; the stand-in is Node's lookup and the route table.

const IPV6 = { address: "2001:db8::1", family: 6 };
const IPV4 = { address: "192.0.2.1", family: 4 };
const QUARTER = 250;

/** How long the system takes to answer both families; 5 s is glibc giving up on IPv6. */
const WHOLES = [
  { ms: 20, ok: true },
  { ms: 20, ok: false },
  // Fails while the IPv4 answer is due.
  { ms: 253, ok: false },
  { ms: 5_000, ok: true },
  { ms: 5_000, ok: false },
] as const;
const IPV4S = [
  { ms: 6, usable: true },
  { ms: 6, usable: false, why: "no address" },
  { ms: 6, usable: false, why: "no route" },
] as const;
const NAMES = WHOLES.flatMap((whole) => IPV4S.map((ipv4) => ({ whole, ipv4 })));
const GAPS = [0, 100, 300];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

type Told = { at: number; found?: LookupAddress[]; error?: string };

async function run(names: readonly (typeof NAMES)[number][], gap: number) {
  const began = Date.now();
  const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const running = new Set<number>();
  let mostHeld = 0;
  const lookup = patientLookup(
    async (hostname, { family }) => {
      const at = Number(hostname);
      const name = names[at] as (typeof NAMES)[number];
      if (family === 4) {
        await after(name.ipv4.ms);
        if (!name.ipv4.usable && name.ipv4.why === "no address") throw new Error("no IPv4");
        // An address the route table refuses is told apart by its last part.
        return [name.ipv4.usable ? IPV4 : { address: "198.51.100.9", family: 4 }];
      }
      running.add(at);
      mostHeld = Math.max(mostHeld, [...running].filter((each) => names[each]?.ipv4.usable).length);
      await after(name.whole.ms);
      running.delete(at);
      if (!name.whole.ok) throw new Error(`whole ${hostname}`);
      return [IPV6, IPV4];
    },
    async (address) => address === IPV4.address,
  );
  const told = names.map(async (_, at): Promise<Told> => {
    await after(at * gap);
    const asked = Date.now();
    return lookup(String(at), {}).then(
      (found) => ({ at: Date.now() - asked, found }),
      (error: Error) => ({ at: Date.now() - asked, error: error.message }),
    );
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(Date.now() - began).toBe(60_000);
  return { told: await Promise.all(told), mostHeld };
}

describe("a name lookup beside an unanswered IPv6 one", () => {
  it.each(GAPS)(
    "answers every mix of three names, each asked %i ms after the last",
    async (gap) => {
      for (const first of NAMES)
        for (const second of NAMES)
          for (const third of NAMES) {
            const names = [first, second, third];
            const { told, mostHeld } = await run(names, gap);
            const mix = JSON.stringify({ names, told });
            expect(mostHeld, mix).toBeLessThanOrEqual(1);
            told.forEach(({ at, found, error }, index) => {
              const { whole, ipv4 } = names[index] as (typeof NAMES)[number];
              if (ipv4.usable && (whole.ok || whole.ms > QUARTER))
                expect(at, mix).toBeLessThanOrEqual(QUARTER + ipv4.ms);
              else expect(at, mix).toBeLessThanOrEqual(QUARTER + ipv4.ms + whole.ms);
              if (whole.ok && !ipv4.usable) expect(found, mix).toEqual([IPV6, IPV4]);
              if (!whole.ok && !ipv4.usable) expect(error, mix).toBe(`whole ${index}`);
              if (whole.ms > QUARTER && ipv4.usable) expect(found, mix).toEqual([IPV4]);
            });
            if (first.whole.ms < QUARTER)
              expect(told[0], mix).toEqual(
                first.whole.ok
                  ? { at: first.whole.ms, found: [IPV6, IPV4] }
                  : { at: first.whole.ms, error: "whole 0" },
              );
          }
    },
  );

  it("shares one lookup of each kind between requests to one name at once", async () => {
    const families: unknown[] = [];
    const lookup = patientLookup(
      (_name, { family }) => {
        families.push(family);
        return family === 4 ? Promise.resolve([IPV4]) : new Promise(() => {});
      },
      async () => true,
    );
    const found = Promise.all(Array.from({ length: 8 }, () => lookup("api.example", {})));
    await vi.advanceTimersByTimeAsync(QUARTER);
    expect(await found).toEqual(Array.from({ length: 8 }, () => [IPV4]));
    expect(families).toEqual([0, 4]);
  });
});
