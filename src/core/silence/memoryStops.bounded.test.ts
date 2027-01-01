import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildProcess } from "../host";
import { MemoryStopNotices } from "../placed/memoryStopNotices";
import { MemoryGuard } from "./memoryGuard";
import type { Program } from "./memoryRule";
import { MemoryStopsFile } from "./memoryStops";
import type { FromGuard, ToGuard } from "./messages";
import { startServerGuard } from "./serverSide";

/**
 * INF-24056's approved plan, rule 8: "every stop is told exactly once, across
 * a stalled server, a restarted server and a lost connection". The guard, its
 * record file, the server's side and what the crewmate's home keeps are the
 * app's own; the two processes' messages wait in lists here, so each order of
 * events can be tried, and nothing the tested code decides is set.
 */

const GIB = 1024 ** 3;
type Event =
  /** The guard stops one more command. */
  | "stop"
  /** The server takes what the guard said; without it, it is stalled. */
  | "server answers"
  /** The guard takes what the server said. */
  | "guard hears"
  /** The server ends with whatever was on its way, and starts again on the same folder. */
  | "restart"
  /** The next telling reaches the home, and its answer is lost. */
  | "answer lost"
  /** The next telling never reaches the home. */
  | "out of reach";
const EVENTS: readonly Event[] = [
  "stop",
  "server answers",
  "guard hears",
  "restart",
  "answer lost",
  "out of reach",
];
const MOST_EVENTS = 5;

const settled = () => new Promise((resolve) => setImmediate(resolve));

/** One Mac and its home, for one order of events. */
async function computer(dataDir: string) {
  mkdirSync(dataDir);
  let clock = 0;
  let commands = 0;
  let table: Program[] = [];
  const tasks: string[] = [];
  const steered: string[] = [];
  const lines: string[] = [];
  const woken = new Set<string>();
  const home = new MemoryStopNotices({
    placeOf: () => "studio-mac",
    woken: (taskId, once) => woken.has(`${taskId} ${once}`),
    recordOnce: () => true,
    activity: (taskId) => lines.push(taskId),
    general: () => {},
    steer: (taskId, wake) => {
      steered.push(taskId);
      woken.add(`${taskId} ${wake.once}`);
    },
    notify: () => null,
    labelOf: () => "Studio Mac",
    schedulerOn: () => true,
  });
  const next: ("answer lost" | "out of reach")[] = [];

  const begin = async () => {
    const toServer: FromGuard[] = [];
    const toGuard: ToGuard[] = [];
    let hear: (message: unknown) => void = () => {};
    const child: HostChildProcess = {
      postMessage: (message) => toGuard.push(message as ToGuard),
      onMessage: (listener) => {
        hear = listener;
      },
      onExit: () => {},
      kill: () => {},
      pid: undefined,
    };
    const server = startServerGuard({
      host: { spawner: { spawn: () => child } },
      dataDir,
      run: "2026-12-30T21:36:00.000Z",
      startsAgain: null,
      log: "",
      memoryOnly: true,
    });
    server.tellsStops(async (stop) => {
      const fault = next.shift();
      if (fault === "out of reach") throw new Error("the home is out of reach");
      const kept = home.heard("studio-mac", stop);
      if (fault) throw new Error("the answer was lost");
      return kept;
    });
    const guard = new MemoryGuard({
      memory: {
        reading: () => ({
          critical: true,
          normal: false,
          freeDiskBytes: null,
          swapUsedBytes: null,
        }),
        programs: () => table,
        program: (pid) => table.find((row) => row.pid === pid) ?? null,
      },
      place: { app: 10, installedBytes: 16 * GIB, machine: () => false },
      stops: await MemoryStopsFile.open(dataDir),
      kill: (target) => {
        table = table.filter(({ group }) => group !== -target);
      },
      tell: (stops) => toServer.push({ type: "stops", stops: [...stops] }),
      clock: () => clock,
      now: () => clock,
      log: () => {},
    });
    return {
      server,
      guard,
      serverAnswers: async () => {
        for (const message of toServer.splice(0)) hear(message);
        await settled();
      },
      guardHears: () => {
        for (const message of toGuard.splice(0))
          if (message.type === "stop-told") guard.told(message.id);
      },
    };
  };
  let now = await begin();

  const happens = async (event: Event) => {
    if (event === "stop") {
      commands += 1;
      const pid = 100 + commands;
      const owner = `task-${commands}`;
      tasks.push(owner);
      const birth = `${pid}.5`;
      table = [
        { pid, parent: 10, group: pid, birth, ended: false, bytes: 4 * GIB, name: "esbuild" },
      ];
      now.guard.changed({ put: [[owner, { kind: "command", owner, pid, birth }]] });
      // As its own timer looks, a second apart, past the wait after the stop before.
      for (let look = 0; look < 20 && table.length; look += 1) {
        clock += 1_000;
        now.guard.look();
      }
      now.guard.stop();
      if (table.length) throw new Error("the command was not stopped");
    } else if (event === "server answers") await now.serverAnswers();
    else if (event === "guard hears") now.guardHears();
    else if (event === "restart") {
      now.server.stop();
      now = await begin();
    } else next.push(event);
  };
  return {
    happens,
    tasks,
    steered,
    lines,
    /** The link is back and nothing is stalled any more. */
    comesToRest: async () => {
      next.length = 0;
      for (let round = 0; round < 3; round += 1) {
        await now.serverAnswers();
        now.server.deliver();
        await settled();
        now.guardHears();
      }
    },
    untold: async () => (await MemoryStopsFile.open(dataDir)).untold.length,
    end: () => now.server.stop(),
  };
}

it("tells each stop exactly once, in every order of up to 5 events after a first stop", async () => {
  const folder = scratchDir("infinitary-memory-stops-");
  const wrong: string[] = [];
  let orders = 0;
  const all = function* (length: number): Generator<Event[]> {
    if (length === 0) yield [];
    else for (const before of all(length - 1)) for (const event of EVENTS) yield [...before, event];
  };
  const one = async (order: Event[]) => {
    orders += 1;
    const mac = await computer(join(folder, String(orders)));
    for (const event of ["stop" as const, ...order]) await mac.happens(event);
    await mac.comesToRest();
    // Nothing is told again by a server started later.
    await mac.happens("restart");
    await mac.comesToRest();
    const left = await mac.untold();
    mac.end();
    const told = [mac.steered, mac.lines].map((heard) => JSON.stringify([...heard].sort()));
    const each = JSON.stringify([...mac.tasks].sort());
    if (told.some((heard) => heard !== each) || left > 0)
      wrong.push(`${order}: ${mac.steered} of ${mac.tasks}, ${left} left`);
  };
  let batch: Promise<void>[] = [];
  for (const order of all(MOST_EVENTS)) {
    batch.push(one(order));
    if (batch.length === 64) {
      await Promise.all(batch);
      batch = [];
    }
  }
  await Promise.all(batch);
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(orders).toBe(6 ** MOST_EVENTS);
}, 60_000);
