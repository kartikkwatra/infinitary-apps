import type { Card } from "@shared/cards";
import {
  PUT_OFF_BY_REPLY_ACTION_ID,
  type TaskEnding,
  taskClosedLineOf,
  taskEndedLineOf,
} from "@shared/endedCard";
import type { KeptPutOff } from "@shared/putOff";
import { DROP_BEFORE_START } from "@shared/recordDrop";
import { mergingClose } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { CLOSE_EVENT_KIND } from "../tasks/taskCloses";
import type { TaskService } from "../tasks/taskService";
import type { LeavingDraft } from "./cardDrafts";
import type { CardServiceHost } from "./cardStackTypes";
import type { EndedCards } from "./endedCards";
import { putOffsLost, questionsLostBy } from "./lostQuestions";
import { reviewedTaskOf } from "./reviewCard";

type Tasks = Pick<TaskService, "get" | "eventsOfKinds">;

/** How a closed record ended, as its unanswered question's line says it. */
function endingOf(record: TaskRecord, data: Record<string, unknown>): TaskEnding {
  const reason = record.closedReason;
  // A release counts as a merging close too, and says more than one.
  if (reason !== "released" && mergingClose(reason)) return { kind: "merged" };
  switch (reason) {
    case "failed":
    case "released":
      return { kind: reason };
    case "cancelled":
    case "discarded":
      return { kind: "dropped" };
    case "finished":
    case "answered":
      return { kind: "finished" };
    default: {
      // Superseded work names what took it over: the task that carries it on,
      // or the attempt that replaced it. A part that only left with its parent
      // names none, so its line says no more than that it closed.
      const other = data.carriedBy ?? data.escalated_to;
      return typeof other === "string" && other
        ? { kind: "carried-on", other }
        : { kind: "closed" };
    }
  }
}

/**
 * The crew cards a task's close leaves with the captain, marked ended, with
 * the line each carries (docs/card-authoring.md, "A question its task's
 * close took down"): the questions the close took down unanswered
 * (`questionsLostBy`), and any other card only while it holds something they
 * entered and never sent. The app's own cards never stay. Undefined for a
 * task not closed, and for the captain's own Drop task, whose confirm line
 * named each card first. `via` marks that press on started work; a captain's
 * cancel without one, such as removing the computer the work ran on, named no
 * card. `lost` names the questions the close took down.
 */
export function cardsEndedWith(
  tasks: Tasks,
  taskId: string,
  stage: () => readonly Card[],
  lost: ReadonlySet<string> = new Set(questionsLostBy(tasks, taskId).map(({ cardId }) => cardId)),
):
  | {
      /** Keeps `card` marked ended when it is one of them: a question they had seen, or any with something unsent on it. Saved in the caller's write. */
      keep(
        ended: Pick<EndedCards, "endWithTask">,
        card: Card,
        draft: LeavingDraft | undefined,
        at: number,
      ): Card | undefined;
    }
  | undefined {
  const record = tasks.get(taskId);
  if (!record?.closedReason) return undefined;
  const close = tasks
    .eventsOfKinds(taskId, [CLOSE_EVENT_KIND[record.closedReason]])
    .findLast(({ data }) => data?.status === record.status && data?.reason === record.closedReason);
  const data = close?.data ?? {};
  if (
    close?.actor === "captain" &&
    record.closedReason === "cancelled" &&
    (typeof data.via === "string" || data[DROP_BEFORE_START] === true)
  )
    return undefined;
  const sentence = typeof data.closingSentence === "string" ? data.closingSentence : undefined;
  // Read whole before any card leaves: each card is kept as the stage last showed it.
  const last = new Map(stage().map((card) => [card.id, card]));
  const name = record.key || record.id;
  return {
    keep: (ended, card, draft, at) => {
      if (card.author === "host") return undefined;
      const left = { shown: last.get(card.id), draft };
      return lost.has(card.id)
        ? ended.endWithTask(left, at, taskEndedLineOf(name, endingOf(record, data), sentence))
        : ended.endWithTask(left, at, taskClosedLineOf(name, sentence), "unsent");
    },
  };
}

/**
 * A closed task's put-off cards, which nothing brings back now: a crew card
 * whose put-off holds something the captain never sent stays by the same
 * rule, aside, since they had sent it out of sight. One still up keeps its own
 * draft, whose count now takes in what the put-off held. A Not until click
 * sent what it left on its put-off, so it leaves nothing unsent.
 */
export function putOffsEndedWith(
  host: Pick<CardServiceHost, "tasks" | "cardStore" | "endedDrafts" | "now">,
  ended: EndedCards,
  taskId: string,
  entries: readonly { card: Card; putOff: KeptPutOff }[],
): void {
  for (const entry of entries) {
    const { card, putOff } = entry;
    if (ended.has(card.id)) {
      host.endedDrafts?.ended(card.id);
      continue;
    }
    if (putOff.action !== PUT_OFF_BY_REPLY_ACTION_ID) continue;
    const draft = host.endedDrafts?.putOff(card.id, putOff);
    if (!draft?.unsent) continue;
    // A reviewer's question is its builder's, whose close is what then closes the review.
    const builder = reviewedTaskOf(card, host.tasks);
    const by = builder && host.tasks.get(builder)?.closedReason ? builder : taskId;
    const aside = [{ ...card, minimized: true as const }];
    const lost = putOffsLost(host.tasks, by, [entry]);
    const stays = cardsEndedWith(host.tasks, by, () => aside, lost);
    if (!stays || card.author === "host") continue;
    const kept = host.cardStore.transaction(() => {
      host.cardStore.moveEnded(card.id, true);
      return stays.keep(ended, card, draft, host.now());
    });
    if (kept) ended.hold(card.id, kept);
  }
}

/**
 * Whether a question the task's last close left marked ended stands in for
 * its closing note, so one ending never leaves two cards. The newest such card
 * takes the note's place: it notifies as the note would, and answers the
 * captain's message when the note would have (`answering`). One kept only for
 * unsent entries never does, since it may stand put aside, where the ending
 * would go unread.
 */
export function standsForClose(
  ended: Pick<EndedCards, "values" | "standIn">,
  tasks: Pick<TaskService, "get">,
  taskId: string,
  answering: boolean,
): boolean {
  const closedAt = tasks.get(taskId)?.closedAt;
  if (closedAt == null) return false;
  const newest = [...ended.values()]
    .filter(
      (card) =>
        card.ended?.by === "host" &&
        !card.ended.quiet &&
        card.ended.at >= closedAt &&
        (card.taskId === taskId || reviewedTaskOf(card, tasks) === taskId),
    )
    .toSorted((a, b) => b.createdAt - a.createdAt)[0];
  if (newest) ended.standIn(newest.id, answering);
  return newest !== undefined;
}
