import * as m from "./i18n/messages.generated.ts";
import { type SaidPart, saidPart } from "./i18n/said.ts";
import type { NowGroupInput } from "./nowPanel.ts";
import type { RequiredActionStatus, StepWayBack } from "./requiredActions.ts";

/** Whether a step or a task waits on the captain, and what brings a step back, apart from the steps' schemas (requiredActions.ts). */

/**
 * What brings a step's card up, in the reader's language; undefined when nothing is set to.
 * It calls each message `stepWayBackSaid` names: `wordSaid` would keep the whole catalog in
 * every panel, whose library reads this for a task's status.
 */
export function stepWayBackWords(wayBack: StepWayBack): string | undefined {
  switch (wayBack.kind) {
    case "event":
      return m.taskStatusStepBackOnEvent({ event: wayBack.event });
    case "work":
      return m.taskStatusStepBackOnWork({ tasks: wayBack.work.join(", ") });
    case "tag":
      return wayBack.tag
        ? m.taskStatusStepBackOnTag({ tag: wayBack.tag })
        : m.taskStatusStepBackOnAnyTag();
    case "none":
      return undefined;
  }
}

/** `stepWayBackWords` as a fact, worded where it is shown; undefined when nothing is set to. */
export function stepWayBackSaid(wayBack: StepWayBack): SaidPart | undefined {
  switch (wayBack.kind) {
    case "event":
      return saidPart("taskStatusStepBackOnEvent", { event: wayBack.event });
    case "work":
      return saidPart("taskStatusStepBackOnWork", { tasks: wayBack.work.join(", ") });
    case "tag":
      return wayBack.tag
        ? saidPart("taskStatusStepBackOnTag", { tag: wayBack.tag })
        : saidPart("taskStatusStepBackOnAnyTag");
    case "none":
      return undefined;
  }
}

/**
 * Whether an open step asks the captain now: its card is up (ready), or they
 * put it off (deferred). A step still held on its waits (blocked) asks
 * nothing until its card comes up by itself, so Tasks lists it under Queued,
 * never Waiting on you (docs/required-actions.md, "A step's waits"). Every
 * reader of "waiting on you" asks this, the phones' generated group table
 * included, which reads blocked as its one held state.
 */
export function stepAsksCaptain(step: Pick<RequiredActionStatus, "state">): boolean {
  return step.state !== "blocked";
}

/**
 * Whether a task waits on the captain now, so it lists under Waiting on you
 * and counts there: a note's answer or a card of it put aside, or, while it
 * is live, a ready decision (`waitingCardId`, which only `isReadyDecision`
 * cards make) or a step whose card is up or that they put off
 * (`stepAsksCaptain`). Anything else a card or step waits on - other work, a
 * tag, an event, a review or a merge held behind its change - is not the
 * captain's to act on yet, so it never lists the task here. Every reader of
 * Waiting on you asks this: the panel's groups, the counts, each project's
 * count and, through the generated table, both phone apps.
 */
export function waitsOnCaptain(
  task: Pick<
    NowGroupInput,
    "status" | "requiredAction" | "waitingCardId" | "minimizedCardId" | "answerNoteId"
  >,
): boolean {
  if (task.answerNoteId || task.minimizedCardId) return true;
  if (task.status !== "open" && task.status !== "active") return false;
  return Boolean(
    task.waitingCardId || (task.requiredAction && stepAsksCaptain(task.requiredAction)),
  );
}
