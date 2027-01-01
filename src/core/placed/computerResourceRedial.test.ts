import { PROTOCOL_VERSION } from "@shared/ipc";
import type {
  ComputerResourceReading,
  ComputerResourcesView,
  ResourceObservation,
} from "@shared/resources";
import { expect, it, vi } from "vitest";
import { ComputerResourceFeed } from "./computerResourceFeed";
import { ComputerResources } from "./computerResources";
import type { WorkDevices } from "./workDevices";

/**
 * INF-21957: a rail panel must never show empty for a moment while it refreshes.
 * A paired computer whose connection is replaced,
 * or drops and is dialed again a second later, keeps its last figures on every push while they are under 10 s old.
 */
it("a paired computer's figures stay on every push while its connection is replaced", async () => {
  vi.useFakeTimers();
  let sequence = 0;
  let inReach = true;
  const listeners = new Set<
    (contact: { deviceId: string; contact: "in-reach" | "gone" }) => void
  >();
  const tell = (contact: "in-reach" | "gone") => {
    inReach = contact === "in-reach";
    for (const listener of listeners) listener({ deviceId: "laptop", contact });
  };
  const work = {
    inReach: () => inReach,
    version: () => ({ contract: PROTOCOL_VERSION, changes: [] }),
    onWorkDevice: (
      listener: (contact: { deviceId: string; contact: "in-reach" | "gone" }) => void,
    ) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // A sample takes its quarter second there, and the network its trip.
    ask: () =>
      new Promise<ResourceObservation>((answer) =>
        setTimeout(
          () =>
            answer({
              epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
              sequence: ++sequence,
              status: "sampled",
              sampleMs: 250,
              cpu: { logicalCpus: 10, idleFraction: 0.4 },
              memory: { totalBytes: 25_769_803_776, freeBytes: 2 * 1024 ** 3 },
            }),
          300,
        ),
      ),
  } as unknown as WorkDevices;
  const pushes: string[] = [];
  const feed = new ComputerResourceFeed({
    resources: new ComputerResources({
      local: { read: async () => Promise.reject(new Error("not read here")) },
      work,
      now: () => Date.now(),
    }),
    computers: () => [{ computerId: "laptop", label: "Work laptop" }],
    onComputers: () => () => {},
    onContact: (listener) => work.onWorkDevice(listener),
    working: () => true,
    emit: (view: ComputerResourcesView) => {
      const reading = view.computers[0]?.reading;
      pushes.push(reading?.status === "fresh" ? "figures" : `no figures: ${reading?.reason}`);
    },
    now: () => Date.now(),
  });
  try {
    await vi.advanceTimersByTimeAsync(6_000);
    expect(pushes.at(-1)).toBe("figures");
    pushes.length = 0;
    tell("in-reach");
    await vi.advanceTimersByTimeAsync(3_000);
    tell("gone");
    await vi.advanceTimersByTimeAsync(1_000);
    tell("in-reach");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pushes.length).toBeGreaterThan(0);
    expect(pushes.filter((push) => push !== "figures")).toEqual([]);
  } finally {
    feed.dispose();
    vi.useRealTimers();
  }
});

/**
 * The same ask, with the rule that what decides on a reading never sees a kept one (docs/heavy-runs.md, "Missing or
 * stale readings admit nothing"). Every order of six looks, each two or five seconds after the last, at a computer
 * that has just answered, is being dialed again or is out of reach.
 */
it("windows get a computer's last good reading until it is ten seconds old, and decisions never do", () => {
  const LOOKS = 6;
  const heard = ["answered", "missing", "out-of-reach"] as const;
  const waits = [2_000, 5_000];
  const steps = heard.flatMap((reading) => waits.map((wait) => ({ reading, wait })));
  const wrong: string[] = [];
  for (let order = 0; order < steps.length ** LOOKS && wrong.length === 0; order += 1) {
    let now = 1_000;
    let answeredAt: number | undefined;
    let current: ComputerResourceReading = { status: "unknown", reason: "missing" };
    let contact = () => {};
    let pushed: (ComputerResourceReading | undefined)[] = [];
    const feed = new ComputerResourceFeed({
      resources: { read: () => current, refresh: async () => current, sampledAt: () => undefined },
      computers: () => [{ computerId: "laptop", label: "Work laptop" }],
      onComputers: () => () => {},
      onContact: (listener) => {
        contact = () => listener({ deviceId: "laptop" });
        return () => {};
      },
      emit: (view, decided) => {
        pushed = [view.computers[0]?.reading, decided.computers[0]?.reading];
      },
      now: () => now,
      setTimer: () => () => {},
    });
    const seen: string[] = [];
    for (let look = 0, rest = order; look < LOOKS; look += 1) {
      const { reading, wait } = steps[rest % steps.length] as (typeof steps)[number];
      rest = Math.floor(rest / steps.length);
      now += wait;
      if (reading === "answered") answeredAt = now;
      current =
        reading === "answered"
          ? { status: "fresh", ageMs: 0, observation: SAMPLE }
          : { status: "unknown", reason: reading };
      seen.push(`${reading} after ${wait}`);
      const age = answeredAt === undefined ? undefined : now - answeredAt;
      const drawn = feed.read().computers[0]?.reading;
      const expected =
        age !== undefined && age <= 10_000
          ? { status: "fresh", ageMs: age }
          : { status: "unknown", reason: reading };
      contact();
      const [pushedView, decided] = pushed;
      for (const reading of [drawn, pushedView]) {
        if (reading === undefined || !matches(reading, expected))
          wrong.push(`${seen.join(", ")}: drew ${JSON.stringify(reading)}`);
      }
      if (decided !== current || feed.snapshot().computers[0]?.reading !== current)
        wrong.push(`${seen.join(", ")}: a decision read a kept figure`);
    }
    feed.dispose();
  }
  expect(wrong).toEqual([]);
});

const SAMPLE: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 250,
  cpu: { logicalCpus: 10, idleFraction: 0.4 },
  memory: { totalBytes: 25_769_803_776, freeBytes: 2 * 1024 ** 3 },
};

function matches(reading: object, expected: Record<string, unknown>): boolean {
  return Object.entries(expected).every(
    ([key, value]) => (reading as Record<string, unknown>)[key] === value,
  );
}
