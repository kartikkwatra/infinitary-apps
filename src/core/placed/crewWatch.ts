import type { LoadSnapshot } from "@shared/load";
import { crewLineBytes, startCrewGroups } from "../crewGroups";
import { hostPlatform } from "../platform";
import { CrewMemory } from "./crewMemory";
import { startWindowsCrew } from "./windowsCrew";

/**
 * Starts the crew's memory ceiling and its watch for one computer's line: on
 * Linux the person's systemd groups (./crewMemory.ts), on Windows one crew
 * job (./windowsCrew.ts). A launch whose resources are stand-ins (a journey)
 * touches neither: its programs start as part 1 alone starts them. The run
 * that starts it calls `stop` as it ends, so the watch's timer never outlives
 * that run; the groups and the crew job stay, as systemd and Windows keep
 * them past the app.
 */
export function startCrewWatch(options: {
  isolated?: boolean;
  /** Where Windows' crew job saves its task jobs for the next run (./windowsCrew.ts). */
  crewFile: string;
}): {
  crew: () => LoadSnapshot["crew"];
  /**
   * The most the heavy-run line gives out: on Linux where the kernel starts
   * slowing the crew, on Windows, which slows nothing, the ceiling itself.
   */
  ceiling: () => number | undefined;
  stop: () => void;
} {
  const none = { crew: () => undefined, ceiling: () => undefined, stop: () => undefined };
  if (options.isolated) return none;
  if (hostPlatform() === "win32") return startWindowsCrew(options.crewFile) ?? none;
  void startCrewGroups();
  const watch = new CrewMemory();
  const stop = watch.start();
  return { crew: () => watch.reading(), ceiling: crewLineBytes, stop };
}
