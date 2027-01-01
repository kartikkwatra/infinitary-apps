import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import type { CrewUpdates } from "./crewUpdates";
import type { CrewWatch } from "./crewWatch";
import type { IdleLadder } from "./idleLadder";
import type { ReviewReads } from "./reviewReads";
import type { ReworkHoldHost } from "./reworkHold";
import { blockerAhead, reviewAhead } from "./reworkWaits";

/**
 * What a reworked merge card's hold reads of the crew. The boot restores
 * held cards before the crew's parts are built, so nothing of `crew` is read
 * while `readable` is false: the read is owed, which holds the card.
 */
export function reworkHoldHostOf(
  options: Pick<CrewSupervisorOptions, "tasks" | "cardStore" | "inbox">,
  now: () => number,
  readable: boolean,
  crew: {
    watch: Pick<CrewWatch, "afterTurnReadOwed">;
    ladder: Pick<IdleLadder, "jobInBound" | "witnesses">;
    updates: Pick<CrewUpdates, "waitsForUpdateThere">;
    reviewReads: Pick<ReviewReads, "openReviewOf">;
  },
): ReworkHoldHost {
  const { tasks, cardStore, inbox } = options;
  return {
    now,
    tasks,
    cardStore,
    readOwed: (record) => !readable || crew.watch.afterTurnReadOwed(record),
    jobRunning: (taskId) => readable && crew.ladder.jobInBound(taskId, now()),
    witnesses: (taskId) => (readable ? crew.ladder.witnesses(taskId, now()) : undefined),
    stuck: (taskId) => inbox.holds.stuck(taskId) !== undefined,
    waitsForUpdate: (taskId) => crew.updates.waitsForUpdateThere(taskId),
    blockerAhead: (record) => blockerAhead(tasks, record),
    reviewAhead: (record, head, since) =>
      reviewAhead(record, head, since, {
        now,
        tasks,
        openReviewOf: (builderId) => crew.reviewReads.openReviewOf(builderId),
        witnesses: (taskId) => crew.ladder.witnesses(taskId, now()),
      }),
  };
}
