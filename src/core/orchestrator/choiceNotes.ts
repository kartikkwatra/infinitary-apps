import type { CardStore, ChoiceNotes } from "../storage/cardStore";
import type { TaskService } from "../tasks/taskService";
import { type ReplyCard, servedReply } from "./readerReplies";
import { runCardIdOf } from "./runCards";

/** One press that sent notes, as an agent reads it. */
export type ServedChoiceNotes = {
  /** Epoch milliseconds. */
  at: number;
  /** The pressed button's label. */
  choice: string;
  /** The run card it was pressed on, when the notes were written on this card's row there. */
  onCard?: string;
  /** The Pointed at block (`pointedAtLines`), each note with its place. */
  notes: string;
};

/**
 * The notes the captain sent with each choice on a card, oldest first, as an
 * agent reads them (docs/card-threads.md, "Pointing at a card"). A card an
 * automation run's card drew as a row also lists the notes written on that
 * row: the button was the run card's, so they were sent there. `words` serves
 * a card's own words, marked when a reader wrote them.
 */
export function servedChoiceNotes(
  host: { cardStore: Pick<CardStore, "choiceNotes">; tasks: TaskService },
  card: ReplyCard,
  words: (on: ReplyCard, text: string) => string,
): ServedChoiceNotes[] {
  const served = (on: ReplyCard, press: ChoiceNotes): ServedChoiceNotes => ({
    at: press.at,
    choice: words(on, press.label ?? press.actionId),
    ...(on.id === card.id ? {} : { onCard: on.id }),
    notes: servedReply(host.tasks, on, { text: "", notes: press.notes }),
  });
  const own = host.cardStore.choiceNotes(card.id).map((press) => served(card, press));
  const run = card.taskId ? host.tasks.capture.automationRun(card.taskId) : undefined;
  if (!run) return own;
  const runCard = { id: runCardIdOf(run.ruleId), author: "host" as const };
  const onRow = host.cardStore.choiceNotes(runCard.id).flatMap((press) => {
    const notes = press.notes.filter(({ where }) => where?.found && where.row?.card === card.id);
    return notes.length > 0 ? [served(runCard, { ...press, notes })] : [];
  });
  return [...own, ...onRow].sort((a, b) => a.at - b.at);
}
