import type { LoadDemand } from "@shared/load";
import { machineName, type RunMachine, scriptOn, sshMachine } from "./codespaces";
import type { OwnRunFacts } from "./githubRunChoice";
import { type LineReach, lineDestinations } from "./lineWait";
import { OWN_CHECKOUTS } from "./ownComputerRemote";
import { emptyCapacity } from "./resourceCapacity";

/**
 * The person's own computers a waiting run can be sent to (docs/heavy-runs.md,
 * "Running on another of your computers"), over the SSH sign-in this computer
 * already holds for them. A computer that joined by its own command is known
 * here by no address, so an address counts only once the computer there shows
 * the device's own id.
 */

/** One of them free for a run now, `roomBytes` the memory no other run sent there counts on. */
export type OwnComputer = { id: string; label: string; processors: number; roomBytes: number };

/** What the router (`GithubRuns`) asks of them. */
export type OwnComputers = {
  /** Reads those a reading is missing or old for. */
  refresh: (now?: "now") => Promise<void>;
  /**
   * Those with an empty line, no move of a task on its way and room for what
   * the run needs there beside what the runs already sent there may still take
   * (`taken`, by when the reading began), the most room first.
   */
  free: (
    need: (id: string) => LoadDemand,
    taken: (id: string, readAt: number) => LoadDemand,
  ) => OwnComputer[];
  /** Why the run's project does not run on it: its system, chip or listed programs. */
  refusal: (taskId: string, computer: OwnComputer) => Promise<string | undefined>;
  open: (computer: Pick<OwnComputer, "id" | "label">, signal: AbortSignal) => Promise<RunMachine>;
  /** Whether the decision model says the run's turn here is not soon; false for any other answer. */
  sooner: (taskId: string, facts: OwnRunFacts) => Promise<boolean>;
};

/** The most processors a run is counted for on a computer with this many. */
export const mostProcessors = (logicalCpus: number): number =>
  emptyCapacity(logicalCpus, 0).cpu / 2;

/** A reading asked for this recently is not asked for again. */
const REFRESH_MS = 30_000;
/** An address that did not show the device is left this long. */
const UNPROVEN_MS = 10 * 60_000;

export type OwnComputersHost = Pick<LineReach, "snapshot" | "readNext" | "takesWork" | "inHours"> &
  Pick<OwnComputers, "refusal" | "sooner"> & {
    /** Whether the app is moving a whole task there, whose own run will want the room. */
    comingTo: (id: string) => boolean;
    /** The addresses this computer signs in to, the device's own first. */
    addresses: (id: string) => string[];
    /** The host key and sign-in it uses for the address (`DevicePairing.sshOptions`). */
    sshOptions: (address: string) => string[] | null;
    sockets: () => Promise<string>;
    now?: () => number;
  };

export function ownComputers(host: OwnComputersHost): OwnComputers {
  const now = host.now ?? Date.now;
  let refreshedAt = Number.NEGATIVE_INFINITY;
  const proven = new Map<string, { address: string; home: string }>();
  const unproven = new Map<string, number>();

  const reach = async (
    id: string,
    label: string,
    address: string,
    root?: string,
  ): Promise<RunMachine> =>
    sshMachine({
      name: id,
      cores: 0,
      label,
      ...(root ? { root } : {}),
      // Nothing may ask a question: no one is there to answer it.
      options: [...(host.sshOptions(address) ?? []), "-o", "BatchMode=yes"],
      host: address,
      sockets: await host.sockets(),
    });

  /** The address where this device answered, with the home folder of its user there. */
  const prove = async (id: string, label: string, signal: AbortSignal) => {
    const known = proven.get(id);
    if (known) return known;
    for (const address of host.addresses(id)) {
      const key = `${id}\n${address}`;
      if (now() - (unproven.get(key) ?? Number.NEGATIVE_INFINITY) < UNPROVEN_MS) continue;
      const machine = await reach(id, label, address);
      // The file holds that computer's sign-in to this one, so only the id leaves it.
      // i18n-exempt: a shell script for the person's own computer
      const { code, stdout } = await machine.run(
        `grep -o '"deviceId" *: *"[^"]*"' "\${XDG_CONFIG_HOME:-$HOME/.config}/infinitary/work/home.json"
printf 'home:%s\\n' "$HOME"`,
        signal,
      );
      const home = /^home:(\/.+)$/m.exec(stdout)?.[1];
      if (code === 0 && home && stdout.includes(`"${id}"`)) {
        const found = { address, home };
        proven.set(id, found);
        return found;
      }
      unproven.set(key, now());
    }
    // i18n-exempt: served to the crewmate by the load command
    throw new Error(`${label} is not reached over SSH`);
  };

  return {
    refresh: async (when) => {
      if (when !== "now" && now() - refreshedAt < REFRESH_MS) return;
      refreshedAt = now();
      const others = host.snapshot().computers.flatMap(({ computerId }) => computerId ?? []);
      await Promise.all(
        others.filter(host.takesWork).map((id) => host.readNext?.(id).catch(() => {})),
      );
    },
    free: (need, taken) => {
      const view = host.snapshot();
      return lineDestinations(view, host)
        .flatMap(({ computerId, label, room }) => {
          if (computerId === null || host.comingTo(computerId)) return [];
          const reading = view.computers.find((one) => one.computerId === computerId)?.reading;
          if (reading?.status !== "fresh") return [];
          const { logicalCpus } = reading.observation.cpu;
          const { cpu, memoryBytes } = need(computerId);
          // A run declares its processors for this computer; one with fewer still
          // runs it, slower, so half of them idle is enough.
          const processors = Math.min(cpu, mostProcessors(logicalCpus));
          const others = taken(computerId, now() - reading.ageMs);
          const roomBytes = room.memoryBytes - others.memoryBytes;
          if (room.cpu - others.cpu < processors || roomBytes < memoryBytes) return [];
          return [{ id: computerId, label, processors: logicalCpus, roomBytes }];
        })
        .sort((a, b) => b.roomBytes - a.roomBytes);
    },
    refusal: host.refusal,
    sooner: host.sooner,
    open: async ({ id, label }, signal) => {
      const { address, home } = await prove(id, label, signal);
      const machine = await reach(
        id,
        label,
        address,
        `${home}/.cache/infinitary-runs/${OWN_CHECKOUTS}`,
      );
      try {
        // i18n-exempt: served to the crewmate by the load command
        await scriptOn(machine, "true", signal, `${machineName(machine)} is not reached over SSH`);
      } catch (error) {
        // It may answer at another of its addresses next time.
        proven.delete(id);
        throw error;
      }
      return machine;
    },
  };
}
