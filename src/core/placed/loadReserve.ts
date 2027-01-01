import type { LoadDemand } from "@shared/load";
import type { MemorySize } from "./heldMemory";
import type { Held } from "./loadRunCalls";

/**
 * The share of its declared memory the line reserves for a run until the run
 * uses more (the captain's 60%). Most runs declare well over what they use, and
 * swap takes what several passing their share at once need.
 */
export const MEMORY_RESERVED_SHARE = 0.6;
/** The margin over what a run past its reservation uses: a tenth, and never under 256 MiB. */
const USE_MARGIN_SHARE = 0.1;
const USE_MARGIN_BYTES = 256 * 1024 ** 2;

/** What the line reserves for a waiting run if it starts now. */
export function askOf(demand: LoadDemand): LoadDemand {
  return { cpu: demand.cpu, memoryBytes: Math.ceil(demand.memoryBytes * MEMORY_RESERVED_SHARE) };
}

/**
 * The most one more run could declare and still start beside the running runs:
 * its reservation must fit, and the rest of its request must stay free, as the
 * rest of a running run's must (`lowered`). The free memory already lacks the
 * margin, which covers that rest too; the crew's ceiling has no such margin.
 */
export function roomForOne(
  free: LoadDemand,
  {
    margin,
    underCeiling,
    lowered,
    installed,
  }: { margin: number; underCeiling: number; lowered: number; installed: number },
): LoadDemand {
  const beside = Math.min(free.memoryBytes - Math.max(0, lowered - margin), underCeiling - lowered);
  const most = Math.min(
    beside / MEMORY_RESERVED_SHARE,
    free.memoryBytes + margin,
    underCeiling,
    installed,
  );
  return { cpu: Math.max(0, free.cpu), memoryBytes: Math.max(0, Math.floor(most)) };
}

/** What the line reserves for a running run: its own from its start, or its declaration where an older app saved none. */
export function reserveOf(held: Held): LoadDemand {
  return held.reserve ?? held.demand;
}

/** The reservation, where it is not the declaration a reader already has beside it. */
export function moved(
  demand: LoadDemand,
  reserve: LoadDemand | undefined,
): { reserve?: LoadDemand } {
  return !reserve || (reserve.cpu === demand.cpu && reserve.memoryBytes === demand.memoryBytes)
    ? {}
    : { reserve };
}

/**
 * What each run using more memory than the line reserves for it reserves from
 * then on: its whole request, or what it uses with the margin where that is
 * more. A reservation never comes back down while its run goes on: a run
 * between two peaks needs its memory again (INA-42, the captain's choice over
 * following a run's use).
 */
export function raisedReserves(
  held: readonly Held[],
  use: { memory: ReadonlyMap<string, MemorySize>; exited: ReadonlyMap<string, number> },
): Map<string, LoadDemand> {
  const raised = new Map<string, LoadDemand>();
  for (const run of held) {
    // By resident memory on Windows too: a raised reservation also comes off the free
    // memory, which still shows what was only committed as free. The crew's ceiling
    // counts committed memory by itself (`LoadLine.admit`, #3556).
    const bytes = use.memory.get(run.id)?.residentBytes ?? 0;
    const reserve = reserveOf(run);
    if (run.state !== "running" || use.exited.has(run.id) || bytes <= reserve.memoryBytes) continue;
    raised.set(run.id, {
      cpu: reserve.cpu,
      memoryBytes: Math.max(
        run.demand.memoryBytes,
        Math.ceil(bytes + Math.max(USE_MARGIN_BYTES, bytes * USE_MARGIN_SHARE)),
      ),
    });
  }
  return raised;
}
