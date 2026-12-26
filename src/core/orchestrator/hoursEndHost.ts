import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { HoursEnd } from "../placed/hoursEnd";
import { localTimeZoneName } from "../prompts/timeZone";
import type { CrewSupervisor } from "./crewSupervisor";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { keptOn } from "./lineKeep";
import { deliverableOf } from "./workShape";

/** The hours-end sweep's reach into the crew (docs/helper.md, "When the hours in a direction end"). */
export function hoursEndOf(
  hours: NonNullable<CrewSupervisorOptions["hoursEnd"]>,
  options: CrewSupervisorOptions,
  crew: Pick<CrewSupervisor, "placement" | "moves" | "watch">,
): HoursEnd {
  const kept = keptOn(options.tasks);
  const clock = hours.clock ?? { now: Date.now, zone: localTimeZoneName };
  return new HoursEnd({
    now: () => clock.now(),
    zone: () => clock.zone(),
    models: hours.models,
    readsHours: () => options.automaticReadsHours?.() === true,
    hoursOf: (computerId) => hours.hoursOf(computerId),
    active: () => options.tasks.listActive(),
    directions: (repoId) => hours.directions(repoId ?? ""),
    describe: (record) => ({
      goal: record.intent?.goal ?? record.prompt,
      delivers: deliverableOf(record),
      project: (record.repoId && options.repos.get(record.repoId)?.name) || "none",
    }),
    computers: () => hours.computers(),
    inReach: (computerId, taskId) =>
      computerId === null || options.machines?.ready(computerId, taskId) === true,
    automatic: (record) => crew.placement.followsAutomatic(record),
    movable: (record) => !crew.moves.eligibility.moveBlocker(record),
    kept: (record) => kept(record.id, record.deviceId ?? null),
    safePause: (taskId) => crew.moves.eligibility.pauseBlockers(taskId).length === 0,
    // Its rehearsal there, so a computer that would refuse the landing is never asked to take it,
    // and a refused move is asked again only once that computer's answer changed. Read from what
    // this Mac last heard of its accounts, as each sweep and the ask read it; the safe pause reads fresh.
    takes: async (record, computerId) =>
      !(await crew.moves.eligibility
        .landingRefusal(
          record,
          computerId ?? RUNS_ON_THIS_MAC,
          crew.moves.eligibility.computerOf(record),
          undefined,
          false,
        )
        .catch(() => ({ kind: "reach" as const, text: "" }))),
    move: (record, to, why) =>
      crew.moves.requestComputerMove(
        record.id,
        to ?? RUNS_ON_THIS_MAC,
        "firstmate",
        [],
        false,
        undefined,
        why,
      ),
    setWatch: (taskId, watch, line) => options.tasks.placement.setHoursWatch(taskId, watch, line),
    deliver: (taskId) => crew.watch.deliverLane(taskId),
    nameOf: (computerId) => crew.moves.computerName(computerId),
  });
}
