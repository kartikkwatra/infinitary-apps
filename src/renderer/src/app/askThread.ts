import type { CardThread } from "@shared/cards";
import { askingFor, homeThreadOf } from "./predictedCards";
import type { ShellGet } from "./store";

/**
 * Asks for a card's thread, by a read or by a reply that answers with it, and
 * applies the answer unless a push replaced the thread while it was out: each
 * copy is the whole thread and a line written after the answer comes by push,
 * so that push is newer and the answer would take its line away again. An ask
 * that comes back with nothing, its answer lost, applies nothing.
 */
export async function askThread(
  get: ShellGet,
  cardId: string,
  ask: () => Promise<CardThread | undefined>,
): Promise<void> {
  const threadAtAsk = homeThreadOf(get(), cardId);
  const reading = askingFor({ thread: cardId });
  const thread = await ask();
  if (!thread) return;
  if (homeThreadOf(get(), cardId) === threadAtAsk)
    get().applyThread(thread.cardId, thread.messages, reading);
  else get().noteReading(reading, { thread });
}
