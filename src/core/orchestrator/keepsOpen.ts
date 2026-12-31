import { type Card, keepsTaskOpen, mergeEffectOf } from "@shared/cards";
import { softHoldWords } from "@shared/holds";
import type { WriteAsk } from "@shared/writeAsk";
import { inSeatCommands } from "../axi/appToolWords";
import type { InboxRow, InboxStore } from "../storage/inboxStore";
import type { ReadQuestion } from "../storage/readQuestions";
import type { TaskRecord } from "../storage/taskRecords";
import { taskHolds } from "../tasks/taskHolds";
import type { TaskService } from "../tasks/taskService";
import type { CrewCore } from "./crewCore";
import { acts, asksOnlyPages, listedOn, waitingOnCards } from "./integrationAsks";
import { asksAbout, reviewedTaskOf } from "./reviewCard";
import { waitingRows } from "./waitingGuidance";
import { innerFactsOf } from "./wakes";

/** The card that keeps a task open, as its crewmate and the first mate are told of it. */
export type CardStillAsking = { id: string; title: string };

/**
 * A message to a task's crewmate that has no answer yet, which keeps the task
 * open past an answer written before it (outside #3305): who sent it, the
 * response request it carries, and the card it was typed under.
 */
export type MessageStillAsking = ReadQuestion & { request?: string };

/** What keeps an answered task open: another card, or a newer message. */
export type StillAsking = CardStillAsking | { message: MessageStillAsking };

/**
 * What an answer on a card did to its answer task: closed it, left it as it
 * was, or left it open for another card that still asks (outside #1940) or a
 * message with no answer yet (outside #3305).
 */
export type AnswerClose = boolean | { stillAsks: StillAsking };

/** What an answered task stays open for, when something does. */
export function stillAskingOf(close: AnswerClose): StillAsking | undefined {
  return typeof close === "object" ? close.stillAsks : undefined;
}

type Tasks = Pick<TaskService, "get" | "listedTasks">;

/**
 * Whether the app's approval card asks the captain to let something change or
 * be sent. An ask past the card's cap waits on a later card that is not up
 * yet, so every ask waiting on the task counts, not only those the card lists.
 */
function approvalActs(asks: readonly WriteAsk[] | undefined, cardId: string): boolean {
  return listedOn(asks, cardId).length > 0 && waitingOnCards(asks).some(acts);
}

/**
 * The one reader of which open card keeps its task open past a merge
 * (INF-2525) or an answer on another of its cards (outside #1940): a
 * crewmate's or the first mate's question (`keepsTaskOpen`), or the app's
 * approval card while a row waiting on the task would change or send something.
 */
export function cardKeepingOpen(
  cards: Iterable<Card>,
  taskId: string,
  tasks: Tasks,
  except?: string,
): Card | undefined {
  for (const card of cards) {
    if (card.id === except || !asksAbout(card, taskId, tasks)) continue;
    if (keepsTaskOpen(card)) return card;
    if (card.author !== "host" || card.taskId !== taskId) continue;
    if (approvalActs(tasks.get(taskId)?.delivery?.writeAsks, card.id)) return card;
  }
  return undefined;
}

/**
 * The card an answer task stays open for once `answered` is answered. A
 * reviewer's question is its builder's, so it never holds the review itself.
 */
export function cardHoldingAnswer(
  cards: Iterable<Card>,
  taskId: string,
  tasks: Tasks,
  answered: string,
): CardStillAsking | undefined {
  const own = [...cards].filter((card) => {
    const reviewed = reviewedTaskOf(card, tasks);
    return reviewed === undefined || reviewed === taskId;
  });
  const card = cardKeepingOpen(own, taskId, tasks, answered);
  return card && { id: card.id, title: card.title };
}

/** What a message on a task's lane asks its crewmate, or undefined for the host's own lines and a card's outcome. */
function questionOf(row: InboxRow): ReadQuestion | undefined {
  if (row.fromFirstmate) return { from: "firstmate" };
  const facts = innerFactsOf(row.facts);
  if (facts?.kind === "crewmate-tab-line") return { from: "captain" };
  if (facts?.kind === "thread-reply")
    return { from: "captain", under: { id: facts.card.id, title: facts.card.title } };
  return undefined;
}

/** What still runs for a task once its crewmate's turn is over: a background job, or the check-back its report named. */
export function worksPastTurn(
  record: Pick<TaskRecord, "id" | "delivery"> | undefined,
  hasRunningJobs: ((taskId: string) => boolean) | undefined,
): boolean {
  return (
    record !== undefined &&
    (hasRunningJobs?.(record.id) === true || record.delivery?.checkBack !== undefined)
  );
}

type Works = Pick<CrewCore, "options" | "starts" | "tasks">;

function crewWorksPastTurn({ options, starts }: Works, taskId: string): boolean {
  return worksPastTurn(
    options.tasks.get(taskId),
    (id) => options.hasRunningJobs?.(id) === true || starts.clientJobStart(id) !== undefined,
  );
}

/**
 * When a task's crewmate had a message: when its session said it read it,
 * since a steer handed over while its model writes is read only at the next
 * request, or its hand-over where no read is known, as after a restart.
 */
function readAt({ tasks }: Works, taskId: string, row: InboxRow): number | undefined {
  return tasks.get(taskId)?.heardRows?.get(row.id) ?? row.deliveredAt ?? undefined;
}

/**
 * A turn that finished ends the questions it and the turns before it read,
 * unless its crewmate still works past it (`carriesOn` for a turn that stopped
 * partway): then the answer may be what that work brings, and the questions
 * outlive their rows. Runs before those rows are acked, once the report's
 * check-back is recorded.
 */
export function noteQuestionsRead(
  core: Works,
  taskId: string,
  read: readonly number[],
  carriesOn: boolean,
): void {
  const { inbox } = core.options;
  if (!carriesOn && !crewWorksPastTurn(core, taskId)) {
    inbox.readQuestions.clear(taskId);
    return;
  }
  for (const id of read) {
    const row = inbox.get(id);
    const question = row && questionOf(row);
    if (question)
      inbox.readQuestions.note(taskId, question, readAt(core, taskId, row) ?? row.createdAt);
  }
}

/** What the reader below takes from the crew, beside the lane. */
export type CrewmateWork = {
  /** Its crewmate's turn runs, or what it left running does. */
  works: boolean;
  /** When it read a message on its lane, or undefined while it has not. */
  readAt: (row: InboxRow) => number | undefined;
  /** Whether a reply typed under a card still waits for its answer there. */
  awaitsReply: (cardId: string) => boolean;
};

/**
 * The message an answer task stays open for once a card written at `written`
 * is answered: a response request still pending, or a question its crewmate
 * read after that card, or has not read yet, and has not finished with. The
 * card can cover only what its crewmate had read, whenever that was sent. A row
 * leaves the lane when the turn that read it ends, so a row still there has no
 * answer, and neither has a question read by a turn whose work goes on
 * (`noteQuestionsRead`). A request's own row counts only through the request,
 * which its crewmate may answer before that turn ends. The host's own lines
 * and a card's outcome ask nothing, and a reply under the answered card itself
 * is what the answer ends.
 */
export function messageHoldingAnswer(
  inbox: InboxStore,
  taskId: string,
  answered: { id: string; written: number },
  crewmate: CrewmateWork,
): MessageStillAsking | undefined {
  const [request] = inbox.pendingResponses(taskId);
  if (request) return { from: "firstmate", request: request.id };
  const waiting = waitingRows(inbox, taskId);
  for (const row of waiting) {
    const read = crewmate.readAt(row);
    if (read !== undefined && read <= answered.written) continue;
    const question = questionOf(row);
    if (question && question.under?.id !== answered.id) return question;
  }
  // A question outlives the work it waited for only until that work's own end is read.
  if (!crewmate.works && waiting.length === 0) return undefined;
  return inbox.readQuestions
    .of(taskId)
    .find(
      ({ question: { under }, at }) =>
        at > answered.written &&
        under?.id !== answered.id &&
        (under === undefined || crewmate.awaitsReply(under.id)),
    )?.question;
}

/** `messageHoldingAnswer` over the crew's lanes, and when they move (`CardServiceHost.newerMessages`). */
export type NewerMessages = {
  holding(
    taskId: string,
    answered: { id: string; written: number },
  ): MessageStillAsking | undefined;
  onChange(listener: () => void): () => void;
};

export function newerMessagesOf(core: Works & Pick<CrewCore, "cards" | "facts">): NewerMessages {
  const { inbox } = core.options;
  return {
    holding: (taskId, answered) => {
      const unread = new Set(core.facts.unheardRows(taskId).map((row) => row.id));
      return messageHoldingAnswer(inbox, taskId, answered, {
        readAt: (row) => (unread.has(row.id) ? undefined : readAt(core, taskId, row)),
        works: core.tasks.get(taskId)?.turn.busy === true || crewWorksPastTurn(core, taskId),
        awaitsReply: (cardId) => core.cards.get(cardId)?.awaiting === "answer",
      });
    },
    onChange: (listener) => inbox.onChange(listener),
  };
}

/**
 * The card on a task that still asks the captain, which holds the first
 * mate's own close (`DoneClose`, `dropHeldByCard`). An unsafe data reader's
 * card asking only to open pages holds none, since the close retires them.
 */
export function cardAskingCaptain(
  cards: readonly Card[],
  record: Pick<TaskRecord, "id" | "delivery">,
): Card | undefined {
  return cards.find(
    (card) =>
      card.taskId === record.id &&
      card.actions.length > 0 &&
      !asksOnlyPages(record.delivery?.writeAsks, card.id),
  );
}

/**
 * Why the first mate's own drop meets the `decisions` hold its close as done
 * meets (outside #1940), or undefined when it does not: `confirm`, after the
 * captain chose the drop, passes it, and so does their recorded override. A
 * merge card is left to the hold on unmerged work, and a step only the
 * captain can do is dropped or replaced by its own rules.
 */
export function dropHeldByCard(
  cards: readonly Card[],
  record: TaskRecord,
  confirm: boolean | undefined,
): string | undefined {
  if (confirm || record.delivery?.captainAction || taskHolds(record, "close").decisionsPassed)
    return undefined;
  const asking = cardAskingCaptain(
    cards.filter((card) => !card.actions.some((action) => mergeEffectOf(action))),
    record,
  );
  if (!asking) return undefined;
  // i18n-exempt: served to the first mate, never shown to a person
  return `Cannot drop task ${record.key || record.id} "${record.title}": its card "${asking.title}" (${asking.id}) still asks the captain, and a drop takes it away unanswered. Pass confirm true after the captain chose to drop it. ${inSeatCommands(softHoldWords("decisions", "firstmate"))}`;
}
