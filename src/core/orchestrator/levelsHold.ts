import { LEVELS_WAIT } from "@shared/placement";
import type { RouteResult } from "../routing/router";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";

/** A start stopped before anything began, while the person's levels hold no available model. */
export class LevelsWait extends Error {
  readonly wait = LEVELS_WAIT;
  constructor() {
    super(LEVELS_WAIT.words);
  }
}

/**
 * A task whose person set the levels themselves, with no model in them
 * available where it runs (`RouteResult.levelsWait`): it goes back in line
 * with a saved wait and the ready sweep starts it once one is, on no model
 * Not in use meanwhile. `before` is the record as it stood before this
 * attempt cleared its wait, which says whether this wait was already said.
 */
export function heldForLevels(
  core: CrewCore,
  before: TaskRecord,
  routed: Pick<RouteResult, "levelsWait"> | undefined,
  ignoreAsk: boolean,
): boolean {
  if (!routed?.levelsWait || core.tasks.has(before.id)) return false;
  core.options.tasks.placement.waitForPlacement(before.id, ignoreAsk, LEVELS_WAIT);
  if (before.shape?.placement_wait?.words === LEVELS_WAIT.words)
    core.options.tasks.placement.setPlacementWait(before.id, LEVELS_WAIT);
  else core.placement.sayAutomaticWait(before, LEVELS_WAIT);
  core.facts.broadcastCrewCounts();
  return true;
}
