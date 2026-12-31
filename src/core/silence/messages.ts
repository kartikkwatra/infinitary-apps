import { type MemoryStopped, memoryStoppedSchema } from "@shared/memoryStopped";
import { z } from "zod";
import type { CrewChange } from "./memoryGuard";
import type { SilenceEvent } from "./record";
import type { SilenceTimes } from "./rule";

/** How the server's service manager starts it again once the guard ended it. */
export type StartsAgain =
  /** By itself, once the process is gone: launchd, systemd, and the work's Task Scheduler entry. */
  | { by: "itself" }
  /** Task Scheduler's entry for the home, which starts an ended run only when asked. */
  | { by: "asked"; schtasks: string; label: string };

/** What the guard is told as it begins (./guardProcess.ts). */
export type GuardOrder = {
  type: "guard";
  pid: number;
  dataDir: string;
  /** The server's start, as its record names it. */
  run: string;
  startsAgain: StartsAgain | null;
  times: SilenceTimes;
  /** A file the guard's own notes go to, since a paused server's log takes none. */
  log: string;
  /**
   * The hard memory limit (docs/run.md), on a Mac only. `machines` begin the
   * names of the programs that run a simulator or a virtual machine, and
   * `machineHosts` are the whole names of those that keep one running;
   * `reading` is a file a development run's test sets the Mac's memory in.
   */
  memory?: { machines: readonly string[]; machineHosts: readonly string[]; reading?: string };
  /** Whether it guards memory alone: a window's own process is never woken or ended. */
  memoryOnly?: boolean;
};

export type ToGuard =
  | GuardOrder
  | { type: "beat"; tick: number }
  | { type: "told"; id: string }
  | ({ type: "crew" } & CrewChange)
  | { type: "stop-told"; id: string };

export type FromGuard =
  | { type: "untold"; events: SilenceEvent[] }
  | { type: "stops"; stops: MemoryStopped[] };

/** Read loosely: the two are built from one version, and only the guard's word has a shape to check. */
export const fromGuardSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("untold"), events: z.array(z.any()) }),
  z.object({ type: z.literal("stops"), stops: z.array(memoryStoppedSchema) }),
]);
