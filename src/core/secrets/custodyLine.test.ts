import { describe, expect, it } from "vitest";
import { CustodyLine } from "./custodyLine";

// Intent: #3433 asks that checks waiting on a stalled keyring share one read and
// that work given up leaves the line, and docs/secrets.md, "Native custody",
// says custody is read again at every use. So sharing may never hand a check a
// reading older than its own question.

type Store = { now: number; written: number };
type Event = "read" | "read other" | "write" | "give up first" | "give up last" | "answer";
const EVENTS: readonly Event[] = [
  "read",
  "read other",
  "write",
  "give up first",
  "give up last",
  "answer",
];

type Asked = {
  slot: string;
  at: number;
  writes: number;
  leave: AbortController;
  gaveUpAt?: number;
  answer?: { began: number; written: number; bytes: Buffer };
  refused?: boolean;
};

const settle = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

/** Plays one order of events over the real line and answers what broke the rule, if anything. */
async function broken(events: readonly Event[]): Promise<string | undefined> {
  const line = new CustodyLine();
  const store: Store = { now: 0, written: 0 };
  const running: (() => void)[] = [];
  const turns: { slot: string; began: number; writes: number }[] = [];
  const asked: Asked[] = [];
  let writes = 0;
  const held = () => new Promise<void>((resolve) => running.push(resolve));
  const read = (slot: string) => {
    const one: Asked = { slot, at: store.now, writes, leave: new AbortController() };
    asked.push(one);
    line
      .read(
        slot,
        async () => {
          const began = store.now;
          turns.push({ slot, began, writes: store.written });
          await held();
          return { kind: "value", began, written: store.written, bytes: Buffer.from([7]) };
        },
        one.leave.signal,
      )
      .then(
        (answer) => {
          one.answer = answer;
        },
        () => {
          one.refused = true;
        },
      );
  };
  const giveUp = (one: Asked | undefined) => {
    if (!one) return;
    one.gaveUpAt = store.now;
    one.leave.abort();
  };
  const open = () => asked.filter((one) => !one.answer && !one.refused);
  const play = async (event: Event) => {
    store.now += 1;
    if (event === "read") read("root");
    else if (event === "read other") read("authority-head");
    else if (event === "write") {
      writes += 1;
      void line.run(async () => {
        await held();
        store.written += 1;
      });
    } else if (event === "give up first") giveUp(open()[0]);
    else if (event === "give up last") giveUp(open().at(-1));
    else running.shift()?.();
    await settle();
  };
  for (const event of events) {
    await play(event);
    if (running.length > 1) return "two operations ran at once";
  }
  for (let i = 0; running.length && i <= events.length; i += 1) await play("answer");
  if (store.written !== writes) return "a write did not run exactly once";
  for (const one of asked) {
    if (one.gaveUpAt !== undefined) {
      if (!one.refused) return "a check that was given up went on waiting";
      continue;
    }
    if (!one.answer) return "a check got no answer";
    if (one.answer.began < one.at) return "a check got a reading that began before it asked";
    if (one.answer.written < one.writes) return "a check missed a write asked before it";
    if (one.answer.bytes[0] !== 7) return "a check got bytes another had cleared";
    one.answer.bytes.fill(0);
  }
  for (const turn of turns) {
    const wanted = asked.some(
      (one) =>
        one.slot === turn.slot &&
        one.at <= turn.began &&
        (one.gaveUpAt === undefined || one.gaveUpAt >= turn.began),
    );
    if (!wanted) return "a read ran that nobody waited for";
  }
  return undefined;
}

function* orders(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of orders(length - 1)) for (const event of EVENTS) yield [...rest, event];
}

describe("the custody line", () => {
  it("answers each check with a reading no older than its question, in every order of six events", async () => {
    let tried = 0;
    for (const events of orders(6)) {
      const fault = await broken(events);
      if (fault) throw new Error(`${fault}: ${events.join(", ")}`);
      tried += 1;
    }
    expect(tried).toBe(46_656);
  });

  it("asks the store once for the checks waiting together", async () => {
    const line = new CustodyLine();
    let free: () => void = () => {};
    let reads = 0;
    void line.run(() => new Promise<void>((resolve) => (free = resolve)));
    const checks = Array.from({ length: 12 }, () =>
      line.read("root", async () => {
        reads += 1;
        return { kind: "value", bytes: Buffer.from("root") };
      }),
    );
    await settle();
    free();
    const answers = await Promise.all(checks);
    expect(reads).toBe(1);
    expect(answers.map((one) => one.bytes.toString())).toEqual(new Array(12).fill("root"));
  });
});
