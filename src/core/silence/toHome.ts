import type { MemoryStopped } from "@shared/memoryStopped";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { SilenceEvent } from "./record";

/** A home that hears a computer's wakes and restarts (`silent-server.md`). */
const SILENT_SERVER = contractChange("silent-server");

/**
 * A computer that runs work tells its home each wake or restart of its own
 * server, once the home is in reach and knows the request; until then the
 * guard's record keeps it.
 */
export function tellsHome(link: {
  state: () => { contact: string; homeChanges?: readonly string[] | null | undefined };
  invoke: (
    channel: "inf:work:silent",
    args: [Pick<SilenceEvent, "id" | "outcome" | "silentMs">],
  ) => Promise<unknown>;
}): (event: SilenceEvent) => Promise<boolean> {
  return async ({ id, outcome, silentMs }) => {
    const state = link.state();
    if (state.contact !== "in-reach" || !listsChange(state.homeChanges, SILENT_SERVER))
      return false;
    await link.invoke("inf:work:silent", [{ id, outcome, silentMs }]);
    return true;
  };
}

/** A home that hears of a stopped program (`memory-stopped.md`). */
const MEMORY_STOPPED = contractChange("memory-stopped");

/** The same for each program the hard memory limit stopped here, which its crewmate hears of there. */
export function tellsHomeOfStops(link: {
  state: () => { contact: string; homeChanges?: readonly string[] | null | undefined };
  invoke: (channel: "inf:work:memory-stopped", args: [MemoryStopped]) => Promise<unknown>;
}): (stop: MemoryStopped) => Promise<boolean> {
  return async (stop) => {
    const state = link.state();
    if (state.contact !== "in-reach" || !listsChange(state.homeChanges, MEMORY_STOPPED))
      return false;
    const answer = (await link.invoke("inf:work:memory-stopped", [stop])) as
      | { kept?: unknown }
      | undefined;
    return answer?.kept === true;
  };
}
