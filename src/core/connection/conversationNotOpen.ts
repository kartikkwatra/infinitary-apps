import { contractChange, listsChange } from "./contractChanges";

/** A computer that marks this refusal on its answer (`conversation-not-open.md`). */
const CONVERSATION_NOT_OPEN = contractChange("conversation-not-open");

/** The words cross as the refusal's error, all that a computer without the change sends, so they never change. */
// i18n-exempt: an internal signal the home reads; no person reads it.
const WORDS = "No conversation is open for this task here.";

/**
 * A computer that runs work was given words for a task whose conversation is
 * not open there: no model took them.
 */
export class ConversationNotOpenError extends Error {
  constructor() {
    super(WORDS);
    this.name = "ConversationNotOpenError";
  }
}

/** Whether a computer listing `changes` refused an order because the task's conversation is not open there. */
export function conversationNotOpen(
  caught: unknown,
  changes: readonly string[] | undefined,
): boolean {
  if (caught instanceof ConversationNotOpenError) return true;
  return (
    !listsChange(changes, CONVERSATION_NOT_OPEN) &&
    caught instanceof Error &&
    caught.message === WORDS
  );
}
