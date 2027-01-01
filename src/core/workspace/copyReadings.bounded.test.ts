import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { changingCopy, copyReading, readAgain, withCopyReadings } from "./copyReadings";

// Formal verification, bounded check. Intent (issue #2711): a call shares one reading of a
// working copy, and that reading must never outlive a step that can change the copy. The rules:
// an answer is never older than the last change the app finished before the ask; an ask is never
// answered by a reading that began before a change the app has since begun or ended, or before
// its own call's `readAgain`; and with none of those between two asks of one call, the second
// reads nothing. Every order of the events below, up to LENGTH of them, runs on the
// real module; the copy is a count its changes move.

const EVENTS = [
  /** Two calls running at once, and one whose call has ended but whose timers still ask. */
  "first asks",
  "second asks",
  "ended asks",
  /** A reading is held between looking at the copy and answering, so a change can pass it. */
  "readings answer",
  "a change begins",
  "the change is made",
  "the change ends",
  "first reads again",
] as const;
type Event = (typeof EVENTS)[number];
const LENGTH = 6;

/** Lets every settled promise reach whoever waits on it. */
const settled = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** A call left running, whose context each later step enters as that call's own work does. */
async function runningCall() {
  const over = deferred<void>();
  const steps: (() => void)[] = [];
  let wake = deferred<void>();
  const call = withCopyReadings(async () => {
    void (async () => {
      for (;;) {
        await wake.promise;
        wake = deferred<void>();
        for (const step of steps.splice(0)) step();
      }
    })();
    await over.promise;
  });
  await settled();
  return {
    step: (run: () => void) => {
      steps.push(run);
      wake.resolve();
      return settled();
    },
    end: async () => {
      over.resolve();
      await call;
    },
  };
}

/** `began` is the event a reading began at. */
type Reading = { version: number; began: number };
/** `version` and `began` are the oldest an answer to this ask may be. */
type Ask = { by: string; oldest: Reading; answer: Promise<Reading> };

async function run(order: readonly Event[]): Promise<void> {
  let version = 0;
  /** The version the last finished change left, which an answer must not be older than. */
  let finished = 0;
  let change: { end: () => void; done: Promise<void> } | undefined;
  let held: (() => void)[] = [];
  let reads = 0;
  const asks: Ask[] = [];
  const calls = {
    first: await runningCall(),
    second: await runningCall(),
    ended: await runningCall(),
  };
  await calls.ended.end();
  let now = 0;
  /** The last event after which each call must read anew. */
  const anew: Record<string, number> = { first: 0, second: 0, ended: 0 };
  /** What each call may still share: false once anything could have made its reading old. */
  const shares: Record<string, boolean> = { first: false, second: false, ended: false };

  const ask = async (by: keyof typeof calls) => {
    const before = reads;
    const mayShare = shares[by];
    await calls[by].step(() => {
      const answer = copyReading("t-1", "checkout", async () => {
        reads++;
        const seen = { version, began: now };
        const gate = deferred<void>();
        held.push(() => gate.resolve());
        await gate.promise;
        return seen;
      });
      asks.push({ by, oldest: { version: finished, began: anew[by] ?? 0 }, answer });
    });
    const read = reads > before;
    if (mayShare) expect(read, `${order.join(", ")}: ${by} read again for nothing`).toBe(false);
    // A call that ended keeps nothing, and what is read during a change is dropped at its end.
    shares[by] = by !== "ended";
    if (by === "ended") expect(read, `${order.join(", ")}: an ended call shared`).toBe(true);
  };
  const stale = () => {
    for (const by of Object.keys(shares)) {
      shares[by] = false;
      anew[by] = now;
    }
  };

  for (const event of order) {
    now++;
    if (event === "first asks") await ask("first");
    else if (event === "second asks") await ask("second");
    else if (event === "ended asks") await ask("ended");
    else if (event === "readings answer") {
      for (const answer of held.splice(0)) answer();
      await settled();
    } else if (event === "a change begins") {
      const over = deferred<void>();
      change = { end: () => over.resolve(), done: changingCopy("t-1", () => over.promise) };
      stale();
      await settled();
    } else if (event === "the change is made") version++;
    else if (event === "the change ends") {
      change?.end();
      await change?.done;
      change = undefined;
      finished = version;
      stale();
    } else {
      await calls.first.step(() => readAgain("t-1"));
      anew.first = now;
      shares.first = false;
    }
  }
  for (const answer of held) answer();
  held = [];
  for (const { by, oldest, answer } of asks) {
    const { version: told, began } = await answer;
    expect(told, `${order.join(", ")}: ${by} was told of an older copy`).toBeGreaterThanOrEqual(
      oldest.version,
    );
    expect(began, `${order.join(", ")}: ${by} shared across a change`).toBeGreaterThanOrEqual(
      oldest.began,
    );
  }
  change?.end();
  await calls.first.end();
  await calls.second.end();
}

/** Every order that can happen: a change is made and ends only while one is under way. */
function* orders(length: number, so: Event[] = [], changing = false): Generator<Event[]> {
  if (so.length > 0) yield so;
  if (so.length === length) return;
  for (const event of EVENTS) {
    if (event === "a change begins" ? changing : event.startsWith("the change") && !changing)
      continue;
    const next =
      event === "a change begins" ? true : event === "the change ends" ? false : changing;
    yield* orders(length, [...so, event], next);
  }
}

describe("a call's shared reading of a working copy", () => {
  it(`is never older than the last finished change or the ask to read again, in every order of up to ${LENGTH} events`, async () => {
    let tried = 0;
    for (const order of orders(LENGTH)) {
      await run(order);
      tried++;
    }
    expect(tried).toBeGreaterThan(50_000);
  }, 60_000);

  it("keeps no reading that failed or that nothing could answer, and each task's own", async () => {
    await withCopyReadings(async () => {
      const answers: (() => Promise<string | null>)[] = [
        () => Promise.reject(new Error("out of reach")),
        () => Promise.resolve(null),
        () => Promise.resolve("inf/footer"),
        () => Promise.resolve("never read"),
      ];
      const ask = (task: string) =>
        copyReading(task, "branch", () => (answers.shift() ?? (() => Promise.resolve("none")))());
      await expect(ask("t-1")).rejects.toThrow("out of reach");
      expect(await ask("t-1")).toBeNull();
      expect(await ask("t-1")).toBe("inf/footer");
      expect(await ask("t-1")).toBe("inf/footer");
      await changingCopy("t-2", async () => {});
      expect(await ask("t-1")).toBe("inf/footer");
      expect(await ask("t-2")).toBe("never read");
      await changingCopy(undefined, async () => {});
      expect(await ask("t-1")).toBe("none");
    });
  });
});
