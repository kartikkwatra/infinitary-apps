import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { MemoryStopped } from "@shared/memoryStopped";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { crewPrograms } from "../placed/crewPrograms";
import { MAC_NAME_LENGTH, MACHINE_HOSTS, MACHINE_PROGRAMS } from "../placed/machinePrograms";
import { hostPlatform } from "../platform";
import { ownInterval, type Repeat, restClock } from "../restClock";
import { type MacMemory, macMemory } from "./macMemory";
import { type FromGuard, fromGuardSchema, type StartsAgain, type ToGuard } from "./messages";
import type { SilenceEvent } from "./record";
import { SILENCE_TIMES, type SilenceTimes, silenceTimesAt } from "./rule";

/**
 * The server's side of its guard (docs/run.md, "When the system pauses it"):
 * it starts the guard's process, refreshes a beat from its main thread, and
 * keeps a second thread ticking, so a main thread that is stuck still leaves
 * a server that uses processor time.
 */
export type SilenceGuardHost = {
  spawner: HostChildSpawner;
  /** How many times faster than real a development run's guard counts; absent in an installed app. */
  speed?: number;
  /** A file a development run's test sets the Mac's memory in (`GuardOrder.memory`). */
  reading?: string;
  /** When this app may start a process of its own, where it cannot yet. */
  ready?: Promise<unknown>;
};

export type ServerGuard = {
  /**
   * Who Activity's lines go to, from now on; true once one is kept. A line
   * told nobody stays in the guard's record for the next `deliver`.
   */
  tells: (tell: (event: SilenceEvent) => boolean | Promise<boolean>) => void;
  /** Who hears of each program the hard memory limit stopped, the same way. */
  tellsStops: (tell: (stop: MemoryStopped) => boolean | Promise<boolean>) => void;
  /** Tries the kept lines again, as when the home is back in reach. */
  deliver: () => void;
  stop: () => void;
};

/** How long a guard that ended by itself is left before it is started again, */
const GUARD_AGAIN_MS = 60_000;
/** and how often the Mac's memory is looked at meanwhile: short of it, the guard starts at once. */
const GUARD_AGAIN_LOOK_MS = 5_000;

/** The second thread: it counts, in memory the main thread reads, and does nothing else. */
const TICKER = `
const { workerData } = require("node:worker_threads");
const ticks = new Int32Array(workerData.ticks);
setInterval(() => Atomics.add(ticks, 0, 1), workerData.every);
`;

/**
 * Which guard this app starts: an installed app always has one, and a
 * development run only where it sets how fast its guard counts
 * (`INFINITARY_SILENCE_GUARD`, 1 for real time).
 */
export function silenceGuardHost(
  spawner: HostChildSpawner,
  build: { packaged: boolean; setting: string | undefined; reading?: string | undefined },
): SilenceGuardHost | undefined {
  if (build.packaged) return { spawner };
  const speed = Number(build.setting);
  return speed >= 1
    ? { spawner, speed, ...(build.reading ? { reading: build.reading } : {}) }
    : undefined;
}

export function startServerGuard(options: {
  host: SilenceGuardHost;
  dataDir: string;
  /** This server's start, as its record names it. */
  run: string;
  startsAgain: StartsAgain | null;
  log: string;
  /** Guards memory alone, for a window that runs its own first mate: nothing wakes or ends it. */
  memoryOnly?: boolean;
}): ServerGuard {
  const { host, dataDir, run, startsAgain, log, memoryOnly = false } = options;
  const mac = hostPlatform() === "darwin";
  const times: SilenceTimes = host.speed ? silenceTimesAt(host.speed) : SILENCE_TIMES;
  const every: Repeat = host.speed ? ownInterval : restClock.every;
  const ticks = new Int32Array(new SharedArrayBuffer(4));
  let ticker: Worker | undefined;
  try {
    if (!memoryOnly)
      ticker = new Worker(TICKER, {
        eval: true,
        workerData: { ticks: ticks.buffer, every: times.beat },
        resourceLimits: { maxOldGenerationSizeMb: 8, maxYoungGenerationSizeMb: 1, stackSizeMb: 1 },
      });
    // Without its ticks the guard only wakes this server and never ends it.
    ticker?.on("error", () => {});
    ticker?.unref();
  } catch {
    ticker = undefined;
  }
  let child: HostChildProcess | undefined;
  let again: NodeJS.Timeout | undefined;
  let stopped = false;
  const post = (message: ToGuard) => child?.postMessage(message);
  const beat = () => post({ type: "beat", tick: Atomics.load(ticks, 0) });
  const events = untoldLines<SilenceEvent>((id) => post({ type: "told", id }));
  const stops = untoldLines<MemoryStopped>((id) => post({ type: "stop-told", id }));
  let unfollow = () => {};
  const start = () => {
    if (stopped) return;
    const started = host.spawner.spawn();
    child = started;
    started.onMessage((message) => {
      const read = fromGuardSchema.safeParse(message);
      if (!read.success) return;
      const said = read.data as FromGuard;
      if (said.type === "untold") events.kept(said.events);
      else stops.kept(said.stops);
    });
    started.onExit(() => {
      unfollow();
      if (child === started) child = undefined;
      if (stopped) return;
      startAgain();
    });
    post({
      type: "guard",
      pid: process.pid,
      dataDir,
      run,
      startsAgain,
      times,
      log,
      ...(memoryOnly ? { memoryOnly } : {}),
      ...(mac
        ? {
            memory: {
              machines: MACHINE_PROGRAMS.map((name) => name.slice(0, MAC_NAME_LENGTH)),
              machineHosts: MACHINE_HOSTS,
              ...(host.reading ? { reading: host.reading } : {}),
            },
          }
        : {}),
    });
    if (mac) unfollow = crewPrograms.follow((change) => post({ type: "crew", ...change }));
    if (!memoryOnly) beat();
  };
  let memory: MacMemory | undefined;
  const startAgain = () => {
    const endedAt = performance.now();
    const look = () => {
      if (mac) memory ??= macMemory();
      const due = performance.now() - endedAt >= GUARD_AGAIN_MS;
      if (due || memory?.reading().normal === false) start();
      else wait();
    };
    const wait = () => {
      again = setTimeout(look, mac ? GUARD_AGAIN_LOOK_MS : GUARD_AGAIN_MS);
      again.unref();
    };
    wait();
  };
  if (host.ready) void host.ready.then(start);
  else start();
  const unbeat = memoryOnly ? () => {} : every(times.beat, beat);
  return {
    tells: events.tells,
    tellsStops: stops.tells,
    deliver: () => {
      events.deliver();
      stops.deliver();
    },
    stop: () => {
      stopped = true;
      unbeat();
      unfollow();
      clearTimeout(again);
      void ticker?.terminate();
      child?.kill();
    },
  };
}

/** What the guard keeps until someone took it: each line is handed over once at a time, and `told` drops it. */
function untoldLines<Line extends { id: string }>(told: (id: string) => void) {
  type Tell = (line: Line) => boolean | Promise<boolean>;
  let untold: Line[] = [];
  const telling = new Set<string>();
  let tell: Tell | undefined;
  const deliver = () => {
    if (!tell) return;
    for (const line of untold) {
      if (telling.has(line.id)) continue;
      telling.add(line.id);
      void Promise.resolve()
        .then(() => tell?.(line) ?? false)
        .catch(() => false)
        .then((kept) => {
          telling.delete(line.id);
          if (!kept) return;
          untold = untold.filter((other) => other.id !== line.id);
          told(line.id);
        });
    }
  };
  return {
    kept: (lines: readonly Line[]) => {
      untold = [...lines];
      deliver();
    },
    tells: (next: Tell) => {
      tell = next;
      deliver();
    },
    deliver,
  };
}

/** The guard's own notes, beside the server's data. */
export function guardLogOf(dataDir: string): string {
  return join(dataDir, "guard.log");
}
