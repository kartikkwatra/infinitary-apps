import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryStopped } from "@shared/memoryStopped";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleGuard } from "../../../tests/helpers/guardBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type MacMemory, macMemory } from "./macMemory";

/**
 * The captain's words behind INF-24056's plan: "immediately stop the process
 * group using the most memory if it is outside the line or far over its
 * declared size, then tell its crewmate. Do this from a process that still
 * works when the main server is stalled. Never stop Infinitary itself or the
 * claude sessions". The guard, the server and each crew program are real, and
 * so are the readings of programs and the stops; only the Mac's own memory is
 * a set reading, so no computer is ever made short of memory.
 */

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
/** A Mac whose sixteenth, the least the limit stops, is 20 MiB. */
const INSTALLED = { installedBytes: 320 * MIB };
const NORMAL = { ...INSTALLED, critical: false, freeDiskBytes: 100 * GIB, swapUsedBytes: GIB };
const CRITICAL = { ...NORMAL, critical: true };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than a second stop could wait: 10 seconds, and two looks. */
const PAST_A_SECOND_STOP = 13_000;

type Holds = {
  as: "command" | "session" | "shell" | "run" | "none";
  owner?: string;
  mb: number;
  declaredMb?: number;
  uncollected?: boolean;
};

describe.runIf(process.platform === "darwin")("the hard memory limit", () => {
  let built: { guard: string; server: string };
  let mac: MacMemory;
  const servers: ChildProcess[] = [];
  const started: { pid: number; birth: string }[] = [];
  const runs = ({ pid, birth }: { pid: number; birth: string }) => {
    const now = mac.program(pid);
    return now?.birth === birth && !now.ended;
  };

  beforeAll(async () => {
    built = await bundleGuard();
    mac = macMemory();
  });
  afterAll(() => {
    for (const server of servers) server.kill("SIGKILL");
    for (const program of started) if (runs(program)) process.kill(program.pid, "SIGKILL");
  });

  async function guarded(dataDir = scratchDir("infinitary-memory-guard-")) {
    const reading = join(dataDir, "reading.json");
    const set = (now: object) => writeFileSync(reading, JSON.stringify(now));
    set(NORMAL);
    const args = [built.guard, dataDir, "1", new Date().toISOString(), "", reading];
    const child = fork(built.server, args);
    servers.push(child);
    const stops: MemoryStopped[] = [];
    const waiting: ((answer: unknown) => void)[] = [];
    child.on("message", (message: { stop?: MemoryStopped; answer?: unknown }) => {
      if (message.stop) stops.push(message.stop);
      if ("answer" in message) waiting.shift()?.(message.answer);
    });
    const ask = (source: string) =>
      new Promise((resolve) => {
        waiting.push(resolve);
        child.send(source);
      });
    await new Promise((resolve) => waiting.push(resolve));
    return {
      child,
      dataDir,
      set,
      stops,
      ask,
      holds: async (what: Holds) => {
        const asked = JSON.stringify({ owner: "task-a", ...what });
        const pid = Number(await ask(`holds(${asked})`));
        const program = { pid, birth: mac.program(pid)?.birth ?? "" };
        started.push(program);
        await vi.waitFor(
          () =>
            expect(mac.programs()?.find((row) => row.pid === pid)?.bytes).toBeGreaterThan(
              what.mb * MIB,
            ),
          { timeout: 30_000, interval: 100 },
        );
        return program;
      },
      block: (ms: number) =>
        ask(`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`),
    };
  }
  const ends = (program: { pid: number; birth: string }) =>
    vi.waitFor(() => expect(runs(program)).toBe(false), { timeout: 30_000, interval: 50 });
  const heard = (stops: readonly MemoryStopped[], count: number) =>
    vi.waitFor(() => expect(stops).toHaveLength(count), { timeout: 30_000, interval: 50 });

  it.concurrent("stops a command while the server is stalled, and the server hears it once it answers", async () => {
    const server = await guarded();
    const session = await server.holds({ as: "session", mb: 80 });
    const command = await server.holds({ as: "shell", mb: 40 });
    let answered = false;
    const blocked = server.block(8_000).then(() => {
      answered = true;
    });
    server.set(CRITICAL);
    await ends(command);
    expect(answered).toBe(false);
    server.set(NORMAL);
    await blocked;
    await heard(server.stops, 1);
    expect(server.stops[0]).toMatchObject({ owner: "task-a", most: { count: 1 } });
    expect(server.stops[0]?.heldBytes).toBeGreaterThan(40 * MIB);
    expect(server.stops[0]?.heldBytes).toBeLessThan(60 * MIB);
    expect(runs(session)).toBe(true);
  });

  it.concurrent("tells the next server of a stop the first one ended before it heard, and no server after that", async () => {
    const first = await guarded();
    const command = await first.holds({ as: "command", mb: 40 });
    void first.block(60_000);
    first.set(CRITICAL);
    await ends(command);
    await sleep(500);
    first.child.kill("SIGKILL");
    await once(first.child, "exit");
    expect(first.stops).toEqual([]);

    const next = await guarded(first.dataDir);
    await heard(next.stops, 1);
    expect(next.stops[0]?.owner).toBe("task-a");
    // The guard has dropped it once it answers what came after.
    await sleep(1_000);
    next.child.kill("SIGKILL");
    await once(next.child, "exit");
    const last = await guarded(first.dataDir);
    await sleep(3_000);
    expect([next.stops.length, last.stops.length]).toEqual([1, 0]);
  });

  it.concurrent("leaves everything but the one command it may stop, however much the others hold", async () => {
    const server = await guarded();
    const spared = [
      await server.holds({ as: "session", mb: 120 }),
      await server.holds({ as: "none", mb: 110 }),
      await server.holds({ as: "run", mb: 100, declaredMb: 70 }),
      await server.holds({ as: "command", mb: 5 }),
    ];
    const over = await server.holds({ as: "run", owner: "task-b", mb: 60, declaredMb: 25 });
    const command = await server.holds({ as: "command", mb: 40 });
    server.set(CRITICAL);
    await heard(server.stops, 2);
    await sleep(PAST_A_SECOND_STOP);
    expect(server.stops).toMatchObject([
      { owner: "task-b", run: { id: `run-${over.pid}`, declaredBytes: 25 * MIB } },
      { owner: "task-a" },
    ]);
    expect(server.stops[1]).not.toHaveProperty("run");
    expect([over, command].map(runs)).toEqual([false, false]);
    expect(spared.map(runs)).toEqual([true, true, true, true]);
    expect(await server.ask("6 * 7")).toBe(42);
  });

  it.concurrent("stops the larger first, and the next 5 seconds or more after it while the pressure lasts", async () => {
    const server = await guarded();
    const small = await server.holds({ as: "command", owner: "task-b", mb: 40 });
    const large = await server.holds({ as: "command", mb: 60 });
    server.set(CRITICAL);
    await ends(large);
    expect(runs(small)).toBe(true);
    await heard(server.stops, 2);
    const [first, second] = server.stops;
    expect([first?.owner, second?.owner]).toEqual(["task-a", "task-b"]);
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(5_000);
  });

  it.concurrent("stops no second one once the reading is back to normal", async () => {
    const server = await guarded();
    const small = await server.holds({ as: "command", mb: 40 });
    const large = await server.holds({ as: "command", mb: 60 });
    server.set(CRITICAL);
    await ends(large);
    server.set(NORMAL);
    await sleep(PAST_A_SECOND_STOP);
    expect(runs(small)).toBe(true);
    expect(server.stops).toHaveLength(1);
  });

  it.concurrent("stops for low disk with swap growing, and for neither alone", async () => {
    const [both, disk, swap] = await Promise.all([guarded(), guarded(), guarded()]);
    const [ended, lowDisk, growingSwap] = await Promise.all(
      [both, disk, swap].map((server) => server.holds({ as: "command", mb: 40 })),
    );
    if (!ended || !lowDisk || !growingSwap) throw new Error("no program");
    // Each guard reads the disk and the swap as they were first.
    await sleep(2_500);
    both.set({ ...NORMAL, freeDiskBytes: 9 * GIB, swapUsedBytes: 2 * GIB });
    disk.set({ ...NORMAL, freeDiskBytes: 9 * GIB });
    swap.set({ ...NORMAL, swapUsedBytes: 2 * GIB });
    await ends(ended);
    await sleep(4_000);
    expect([lowDisk, growingSwap].map(runs)).toEqual([true, true]);
  });

  it.concurrent("counts a group whose ended programs nobody collected as gone", async () => {
    const server = await guarded();
    const small = await server.holds({ as: "command", mb: 40 });
    const large = await server.holds({ as: "command", mb: 60, uncollected: true });
    server.set(CRITICAL);
    await ends(large);
    await ends(small);
    expect(mac.program(large.pid)).toMatchObject({ birth: large.birth, ended: true });
    await heard(server.stops, 2);
    // A stop that did not finish would hold the next one back for 10.
    const [first, second] = server.stops;
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeLessThan(10_000);
  });
});
