import { appendFile } from "node:fs/promises";
import { SilenceGuard } from "./guard";
import { macMemory } from "./macMemory";
import { MemoryGuard } from "./memoryGuard";
import { MemoryStopsFile } from "./memoryStops";
import type { FromGuard, GuardOrder, ToGuard } from "./messages";
import { folderAnswers, SilenceRecordFile } from "./record";
import { serverProcess } from "./serverProcess";
import { setReading } from "./setReading";
import { STARTS_ITSELF, startsByTask } from "./taskStart";

/**
 * The guard's own process (docs/run.md, "When the system pauses it"), which
 * a system that pauses the server whole leaves running. The same file runs
 * under Electron's `utilityProcess` in the app and under a plain `fork` in
 * tests, and it ends with the server, whichever way that goes.
 */

type Guards = { silence?: SilenceGuard; memory?: MemoryGuard };
let guards: Guards | undefined;
/** What came while the guard was still beginning, in order. */
let early: ToGuard[] | undefined;

const send = connect((message) => {
  if (message.type === "guard") {
    if (guards || early) return;
    early = [];
    void begin(message).then((begun) => {
      guards = begun;
      for (const waiting of early?.splice(0) ?? []) pass(waiting);
    });
  } else if (guards) pass(message);
  else early?.push(message);
});

function pass(message: ToGuard): void {
  if (message.type === "beat") guards?.silence?.beat(message.tick);
  else if (message.type === "told") guards?.silence?.told(message.id);
  else if (message.type === "crew") guards?.memory?.changed(message);
  else if (message.type === "stop-told") guards?.memory?.told(message.id);
}

async function begin(order: GuardOrder): Promise<Guards> {
  let logged: Promise<void> = Promise.resolve();
  const log = (line: string): Promise<void> => {
    const at = new Date().toISOString();
    logged = logged
      .then(() => appendFile(order.log, `${at} [guard] ${line}\n`, { mode: 0o600 }))
      // A folder that takes no line is one of the reasons a server is never ended.
      .catch(() => {});
    return logged;
  };
  // Neither half waits for the other: a computer short of memory may take long over a file.
  const [silence, memory] = await Promise.all([
    order.memoryOnly ? undefined : guardServer(order, log, () => logged),
    order.memory ? guardMemory(order, order.memory, log) : undefined,
  ]);
  return { ...(silence ? { silence } : {}), ...(memory ? { memory } : {}) };
}

async function guardServer(
  order: GuardOrder,
  log: (line: string) => Promise<void>,
  logged: () => Promise<void>,
): Promise<SilenceGuard | undefined> {
  const server = await serverProcess(order.pid);
  if (!server) {
    void log("the system would not say which process the server is, so nothing guards it");
    return undefined;
  }
  return new SilenceGuard(
    {
      server,
      record: await SilenceRecordFile.open(order.dataDir, order.run),
      folder: () => folderAnswers(order.dataDir),
      startsAgain:
        order.startsAgain?.by === "asked"
          ? startsByTask(order.pid, order.startsAgain.schtasks, order.startsAgain.label)
          : order.startsAgain && STARTS_ITSELF,
      tell: (events) => send({ type: "untold", events: [...events] }),
      done: () => void logged().then(() => process.exit(0)),
      clock: () => performance.now(),
      now: Date.now,
      log,
    },
    order.times,
  );
}

async function guardMemory(
  order: GuardOrder,
  { machines, machineHosts, reading }: NonNullable<GuardOrder["memory"]>,
  log: (line: string) => Promise<void>,
): Promise<MemoryGuard | undefined> {
  try {
    const memory = reading ? await setReading(macMemory(), reading) : macMemory();
    const installedBytes = memory.installedBytes();
    if (!(installedBytes > 0)) throw new Error("the installed memory is unknown");
    return new MemoryGuard({
      memory,
      place: {
        app: order.pid,
        installedBytes,
        machine: (name) =>
          machineHosts.includes(name) || machines.some((machine) => name.startsWith(machine)),
      },
      stops: await MemoryStopsFile.open(order.dataDir),
      kill: (target) => {
        process.kill(target, "SIGKILL");
      },
      tell: (stops) => send({ type: "stops", stops: [...stops] }),
      clock: () => performance.now(),
      now: Date.now,
      log,
    });
  } catch (error) {
    // i18n-exempt: a line of the guard's own notes, never shown to a person
    void log(`the memory limit cannot run: ${error instanceof Error ? error.message : error}`);
    return undefined;
  }
}

function connect(heard: (message: ToGuard) => void): (message: FromGuard) => void {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    electronPort.on("message", (event) => heard(event.data as ToGuard));
    return (message) => electronPort.postMessage(message);
  }
  process.on("message", (message) => heard(message as ToGuard));
  process.on("disconnect", () => process.exit(0));
  return (message) => {
    process.send?.(message);
  };
}
