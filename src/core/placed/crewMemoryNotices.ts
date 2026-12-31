import type { CrewMemoryEvent } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import type { TypedWake } from "../orchestrator/wakes";

const ONCE_PREFIX = "crew-memory:";

export type CrewMemoryFacts = {
  kind: "crew-memory";
  /** The computer whose system held, refused or stopped the program, as the captain names it. */
  label: string;
  event: CrewMemoryEvent["kind"];
  /** A held event where Windows refused a program more memory at the ceiling. */
  refused?: true;
  program?: string;
  memoryBytes: number;
  /** The most memory the refused run had committed (`CrewMemoryEvent.committedPeakBytes`). */
  committedPeakBytes?: number;
  /** That computer's heavy-run line is off, so a declaration there holds nothing back. */
  lineOff?: true;
  ceilingBytes: number;
};

/**
 * Tells a task's crewmate, once per event, that the kernel held its programs
 * at the crew's memory ceiling or stopped one of them (#480, INF-11789's plan,
 * part 2), or that Windows refused one more memory there (part 3), and writes
 * one Activity line on the task. The crewmate decides what
 * to do; nothing here stops, pauses or slows a program. The first mate's own
 * shell's programs belong to no task, so nobody is told.
 */
export class CrewMemoryNotices {
  private readonly told = new Set<string>();

  constructor(
    private readonly options: {
      /** Whether the task is open or active, so a crewmate can hear it. */
      open: (taskId: string) => boolean;
      /** Records the once-name on the task's lane; false when it was already there, across restarts. */
      recordOnce: (taskId: string, once: string) => boolean;
      /** Writes the task's Activity line. */
      activity: (taskId: string, facts: CrewMemoryFacts) => void;
      steer: (taskId: string, wake: TypedWake) => unknown;
    },
  ) {}

  observe(view: ComputerResourcesView): void {
    for (const { computerId, label, load } of view.computers) {
      for (const event of load?.crew?.events ?? []) {
        const once = `${ONCE_PREFIX}${computerId ?? "home"}:${event.id}`;
        if (this.told.has(once) || !this.options.open(event.taskId)) continue;
        this.told.add(once);
        if (!this.options.recordOnce(event.taskId, once)) continue;
        const facts: CrewMemoryFacts = {
          kind: "crew-memory",
          label,
          event: event.kind,
          ...(event.refused ? { refused: true as const } : {}),
          ...(event.program === undefined ? {} : { program: event.program }),
          memoryBytes: event.memoryBytes,
          ...(event.committedPeakBytes === undefined
            ? {}
            : { committedPeakBytes: event.committedPeakBytes }),
          ...(event.refused && load?.scheduler === "off" ? { lineOff: true as const } : {}),
          ceilingBytes: event.ceilingBytes,
        };
        this.options.activity(event.taskId, facts);
        this.options.steer(event.taskId, { facts });
      }
    }
  }
}
