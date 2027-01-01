import { ReadRound } from "../plugins/reads/oneTime";
import { askingFor, homeCardsOf } from "./predictedCards";
import type { ShellGet } from "./store";

/**
 * Reads the cards again and applies them, unless a push replaced the stack
 * while the read was out: that push is newer. `settled` runs in the same
 * callback, so what it sets lands in the same render as the cards.
 */
export function readCardsAgain(
  get: ShellGet,
  settled?: () => void,
  round = new ReadRound(),
): Promise<void> {
  const stackAtRead = homeCardsOf(get());
  const reading = askingFor("cards");
  return round
    .ask("inf:cards:list", [], () => window.infinitary.cards.list())
    .then((cards) => {
      if (homeCardsOf(get()) === stackAtRead) get().applyCards(cards, reading);
      else get().noteReading(reading, { cards });
      settled?.();
    });
}
