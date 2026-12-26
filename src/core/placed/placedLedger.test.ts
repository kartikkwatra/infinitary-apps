import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type CallLine, PlacedLedger } from "./placedLedger";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

/**
 * Each sync to disk a keep asks for, held while `held` is set until the check
 * runs it, so the check chooses the order the syncs finish in rather than the
 * thread pool; the sync itself is the real one.
 */
const syncs = vi.hoisted(() => ({ held: false, waiting: [] as (() => void)[] }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const fsync = ((fd: number, done: (error: NodeJS.ErrnoException | null) => void) => {
    if (syncs.held) syncs.waiting.push(() => real.fsync(fd, done));
    else real.fsync(fd, done);
  }) as typeof real.fsync;
  return { ...real, default: { ...real, fsync }, fsync };
});

/**
 * The answers the home keeps for a task on a computer that runs work
 * (`calls.jsonl`): only a missing file holds none. One that cannot be read
 * fails whatever reads it, rather than reading as no answer yet (INF-6032).
 */

const answered: CallLine = {
  callId: "progress-kept",
  channel: "inf:work:progress",
  after: 3,
  answer: { ok: true },
};
const refused: CallLine = {
  callId: answered.callId,
  channel: answered.channel,
  after: 4,
  error: "Refused.",
};

/** A folder listing's answer, the size of a long one a crewmate's command reads. */
function listing(callId: string, after = 1): CallLine {
  return {
    callId,
    channel: "inf:work:files",
    after,
    answer: { entries: `${callId} `.repeat(16 * 1024) },
  };
}

/**
 * Keeps a listing's answer, answering only a weak hold on the line kept. Kept
 * out of the test's own function, so no variable of that function's scope
 * reaches the line.
 */
async function keepWeakly(ledger: PlacedLedger, callId: string): Promise<WeakRef<CallLine>> {
  const line = listing(callId);
  await ledger.keep(line);
  return new WeakRef(line);
}

/** The ledger's answer to a callback asked again, answering only a weak hold on it. */
async function answerWeakly(ledger: PlacedLedger, callId: string): Promise<WeakRef<CallLine>> {
  return new WeakRef(await (ledger.answered(callId) as Promise<CallLine>));
}

/** The code of the error `read` throws in the same step, before any promise it answers settles. */
function failure(read: () => unknown): string | undefined {
  try {
    read();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
  return undefined;
}

describe("a placed task's kept answers", () => {
  it("holds none before its first answer, and keeps that answer for the next read", async () => {
    const dir = join(scratchDir("placed-ledger-"), "placed");
    const ledger = new PlacedLedger(dir);
    expect(ledger.answered(answered.callId)).toBeUndefined();
    expect(await ledger.lines()).toEqual([]);
    await ledger.keep(answered);
    expect(await new PlacedLedger(dir).answered(answered.callId)).toEqual(answered);
  });

  // The freeze recorder found the main thread waiting on each kept answer's
  // sync to disk; the sync now waits in the thread pool.
  it("returns from keep before the answer's sync is done", async () => {
    const ledger = new PlacedLedger(join(scratchDir("placed-ledger-"), "placed"));
    let synced = false;
    const kept = ledger.keep(answered).then(() => {
      synced = true;
    });
    for (let tick = 0; tick < 10; tick++) await Promise.resolve();
    expect(synced).toBe(false);
    await kept;
    expect(await ledger.answered(answered.callId)).toEqual(answered);
  });

  // Rule (docs/helper.md, "Work requests"; AppendLog; `lines`): the file holds
  // every kept answer whole, in the order it was kept, and the ledger answers
  // and lists one only once its sync to disk is done, in that same order.
  // Bounded check: every order of up to five steps, each step keeping an
  // answer or finishing any one sync still held.
  it("holds answers in keep order and answers each only once its keep resolved, in every order of keeps and finished syncs up to five steps", async () => {
    type Step = "keep" | number;
    const orders: Step[][] = [];
    const grow = (order: Step[], held: number) => {
      if (order.length > 0) orders.push(order);
      if (order.length === 5) return;
      grow([...order, "keep"], held + 1);
      for (let index = 0; index < held; index++) grow([...order, index], held - 1);
    };
    grow([], 0);
    syncs.held = true;
    try {
      for (const order of orders) {
        const dir = join(scratchDir("placed-ledger-"), "placed");
        const ledger = new PlacedLedger(dir);
        const kept: CallLine[] = [];
        const held: { finish: () => void; keeping: Promise<void> }[] = [];
        const resolved = new Set<string>();
        const holds = async (step: string) => {
          const why = `${order.join(",")} at ${step}`;
          const file = join(dir, "calls.jsonl");
          const text = kept.length > 0 ? readFileSync(file, "utf8") : "";
          expect(text, why).toBe(kept.map((line) => `${JSON.stringify(line)}\n`).join(""));
          expect(await ledger.lines(), why).toEqual(
            kept.filter((line) => resolved.has(line.callId)),
          );
          for (const line of kept)
            expect(ledger.answered(line.callId) !== undefined, why).toBe(resolved.has(line.callId));
        };
        const finish = async (index: number) => {
          for (const sync of held.splice(index, 1)) {
            sync.finish();
            await sync.keeping;
          }
        };
        for (const [index, step] of order.entries()) {
          if (step === "keep") {
            const line: CallLine = {
              callId: `progress-${index}`,
              channel: "inf:work:progress",
              after: index,
              answer: { ok: true },
            };
            kept.push(line);
            const keeping = ledger.keep(line).then(() => void resolved.add(line.callId));
            expect(
              syncs.waiting,
              `${order.join(",")}: each keep asks for its sync at once`,
            ).toHaveLength(1);
            held.push(...syncs.waiting.splice(0).map((finish) => ({ finish, keeping })));
          } else await finish(step);
          await holds(`${step} ${index}`);
        }
        while (held.length > 0) await finish(0);
        await holds("end");
        expect(await new PlacedLedger(dir).lines()).toEqual(kept);
      }
    } finally {
      syncs.held = false;
      syncs.waiting.length = 0;
    }
  });

  it("fails to answer or keep while its file cannot be read, and answers once it can", async () => {
    const dir = scratchDir("placed-ledger-");
    const calls = join(dir, "calls.jsonl");
    // A folder where the file belongs cannot be read on macOS, Linux or Windows.
    mkdirSync(calls);
    const ledger = new PlacedLedger(dir);
    expect(failure(() => ledger.answered(answered.callId))).toBe("EISDIR");
    expect(failure(() => ledger.lines())).toBe("EISDIR");
    expect(failure(() => ledger.keep(refused))).toBe("EISDIR");
    rmSync(calls, { recursive: true });
    writeFileSync(calls, `${JSON.stringify(answered)}\n`);
    expect(await ledger.answered(answered.callId)).toEqual(answered);
    expect(await ledger.lines()).toEqual([answered]);
  });

  // Windows has no write-only file, and root reads any file.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps no refusal over an answer it could not read",
    async () => {
      const dir = scratchDir("placed-ledger-");
      const calls = join(dir, "calls.jsonl");
      writeFileSync(calls, `${JSON.stringify(answered)}\n`);
      chmodSync(calls, 0o200);
      const ledger = new PlacedLedger(dir);
      try {
        expect(failure(() => ledger.answered(answered.callId))).toBe("EACCES");
        expect(failure(() => ledger.keep(refused))).toBe("EACCES");
      } finally {
        chmodSync(calls, 0o600);
      }
      expect(readFileSync(calls, "utf8")).toBe(`${JSON.stringify(answered)}\n`);
      expect(await ledger.answered(answered.callId)).toEqual(answered);
    },
  );

  // A long conversation's answers run to tens of megabytes, for every task
  // the home loads until it restarts: an answer stays in the file, and only
  // a callback asked again reads it back.
  it("holds none of the answers it keeps or reads, and answers each callback asked again from its file", async () => {
    const dir = join(scratchDir("placed-ledger-"), "placed");
    const ledger = new PlacedLedger(dir);
    const kept = await keepWeakly(ledger, "listing-kept");
    const reader = new PlacedLedger(dir);
    const read = await answerWeakly(reader, "listing-kept");
    // A weak hold made in this turn keeps its object until the turn ends.
    await new Promise((resolve) => setImmediate(resolve));
    collect();

    expect(kept.deref()).toBeUndefined();
    expect(read.deref()).toBeUndefined();
    expect(await ledger.answered("listing-kept")).toEqual(listing("listing-kept"));
    expect(await reader.answered("listing-kept")).toEqual(listing("listing-kept"));
  });

  it("still answers what it kept before the conversation's count was set aside, and lists only what it kept since", async () => {
    const root = scratchDir("placed-ledger-");
    const dir = join(root, "placed");
    const ledger = new PlacedLedger(dir);
    await ledger.keep(answered);
    ledger.setAside(join(root, "placed-before"));
    const later = listing("listing-later");
    await ledger.keep(later);

    expect(await ledger.answered(answered.callId)).toEqual(answered);
    expect(await ledger.answered(later.callId)).toEqual(later);
    expect(await ledger.lines()).toEqual([answered, later]);
    expect(await new PlacedLedger(dir).lines()).toEqual([later]);
    expect(await new PlacedLedger(join(root, "placed-before")).lines()).toEqual([answered]);
  });

  it("finds its answers again in a file written again whole in another order", async () => {
    const dir = join(scratchDir("placed-ledger-"), "placed");
    const ledger = new PlacedLedger(dir);
    const other = listing("listing-other");
    await ledger.keep(answered);
    await ledger.keep(other);
    writeFileSync(
      join(dir, "calls.jsonl"),
      [other, answered].map((line) => `${JSON.stringify(line)}\n`).join(""),
    );

    expect(await ledger.answered(answered.callId)).toEqual(answered);
    expect(await ledger.answered(other.callId)).toEqual(other);
  });

  it("lists the reports given since a turn's end, in the order they were kept", async () => {
    const dir = join(scratchDir("placed-ledger-"), "placed");
    const ledger = new PlacedLedger(dir);
    const report = (callId: string, after: number): CallLine => ({
      callId,
      channel: "inf:work:report",
      after,
      answer: { text: "Reported." },
      report: { text: `Report ${callId}.` },
    });
    await ledger.keep(report("report-before", 2));
    await ledger.keep(report("report-at", 5));
    await ledger.keep(listing("listing-after", 6));
    await ledger.keep(report("report-after", 7));

    expect(new PlacedLedger(dir).reports(5)).toEqual([
      report("report-at", 5),
      report("report-after", 7),
    ]);
  });
});
