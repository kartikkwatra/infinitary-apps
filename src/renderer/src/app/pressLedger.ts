import type { Card, CardMessage } from "@shared/cards";
import type { ChangePress, ReplyLine, ReplyPress } from "@shared/changePresses";
import { type CardIntent, cardEvidence, foldCards, type IntentEvidence } from "@shared/intents";
import { type HeldPress, type PressEnd, type StepEvent, stepPresses } from "./pressSteps";

/**
 * The window's press ledger (primitives/predicted-changes.md): each press the
 * home has not yet shown, in the order sent. Pure: it holds no list of its own
 * and sends nothing. The home's last lists stay as they came, and what the
 * window draws is those lists with these presses folded over them, so taking a
 * press back is dropping it.
 */

/** How long an accepted press waits for a list that shows it, as the phone's serve watchdog does. */
export const PRESS_WAIT_MS = 15_000;

/** A reply, held once its thread has more of the captain's messages than `before`. */
export type ReplyIntent = ReplyPress & { before: number };

export type Press = HeldPress & {
  /** The change request's own number, unique in this window. */
  id: number;
  intent: CardIntent | ReplyIntent;
  /** When it was pressed, which a reply's line carries. */
  at: number;
};

/** What the home last said, untouched. */
export type HomeLists = {
  cards: readonly Card[];
  /** Only threads this window has read. */
  threads: Readonly<Record<string, readonly CardMessage[]>>;
};

/**
 * A list this window asked for, by its place in the window's count of
 * readings: one asked for after an answer was lost says whether that change was
 * made. A push says nothing of the kind, since the home may have sent it before.
 */
export type Reading = { of: "cards" | { thread: string }; asked: number };

export type PressEvent =
  | Exclude<StepEvent<Press>, { kind: "heard" }>
  /** `overtaken` is what a reading said when a push took its place, so the home's lists are not it. */
  | { kind: "heard"; reading?: Reading | undefined; overtaken?: HomeLists };

export type EndedPress = { press: Press; end: PressEnd };

const isReply = (intent: Press["intent"]): intent is ReplyIntent => intent.kind === "reply";

/** Presses on one target settle in the order made: a card's place, its seen mark and its thread are three. */
function targetOf({ intent }: Press): string {
  const part = isReply(intent) ? "thread" : intent.kind === "seen" ? "seen" : "place";
  return `${part}:${intent.card}`;
}

const captainWords = (messages: readonly CardMessage[]): number =>
  messages.filter((message) => message.who === "captain").length;

/** The cards a press under way takes off the stage. */
export const pressedAway = (presses: readonly Press[]): string[] => [
  ...new Set(
    presses.flatMap(({ intent }) =>
      intent.kind === "close" || intent.kind === "choose" || intent.kind === "putAside"
        ? [intent.card]
        : [],
    ),
  ),
];

/** Where the captain's message that answered a held reply stands among the thread's. */
export function answeredBy(
  press: Press,
  messages: readonly CardMessage[],
): CardMessage | undefined {
  if (!isReply(press.intent)) return undefined;
  return messages.filter((message) => message.who === "captain")[press.intent.before];
}

function evidenceOf({ intent }: Press, home: HomeLists): IntentEvidence {
  if (!isReply(intent)) return cardEvidence(intent, home.cards);
  const thread = home.threads[intent.card];
  if (thread && captainWords(thread) > intent.before) return "holds";
  return home.cards.some((card) => card.id === intent.card) ? "lacks" : "void";
}

function readSince(press: Press, reading: Reading | undefined): boolean {
  if (!reading || press.lostAt === undefined || reading.asked <= press.lostAt) return false;
  return isReply(press.intent)
    ? reading.of !== "cards" && reading.of.thread === press.intent.card
    : reading.of === "cards";
}

/** `presses` without `gone`; a reply that never joined its thread no longer counts toward the later ones there. */
function without(presses: readonly Press[], gone: Press, end: PressEnd): Press[] {
  const at = presses.indexOf(gone);
  return presses
    .filter((press) => press !== gone)
    .map((press, index) =>
      isReply(gone.intent) &&
      end !== "held" &&
      index >= at &&
      isReply(press.intent) &&
      press.intent.card === gone.intent.card
        ? { ...press, intent: { ...press.intent, before: press.intent.before - 1 } }
        : press,
    );
}

/** One thing that happened, and the presses it ended, over the home's lists as they now stand. */
export function stepLedger(
  before: readonly Press[],
  event: PressEvent,
  home: HomeLists,
): { presses: readonly Press[]; ended: EndedPress[] } {
  const heard = event.kind === "heard" ? event : undefined;
  return stepPresses<Press>(before, event, {
    targetOf,
    evidenceOf: (press) => evidenceOf(press, home),
    // The push may be the older of the two: a press the reading shows is made, and its list is on the way.
    deniedSince: (press) =>
      readSince(press, heard?.reading) && evidenceOf(press, heard?.overtaken ?? home) === "lacks",
    // A sighting is the window's own report: one the home may not have goes again by itself.
    letsGo: (press) => press.intent.kind === "seen",
    without,
  });
}

/**
 * The press as the window draws it: named by the card it stood on, or nothing
 * where the home alone can say what comes of it. A request's open-browser
 * choice keeps its card up beside the page (docs/task-browser.md, "The request
 * beside the page"), and a reply is drawn only under a thread already read.
 */
export function drawnPress(
  change: ChangePress,
  id: number,
  at: number,
  home: HomeLists,
  pending: readonly Press[],
): Press | undefined {
  const card = home.cards.find((entry) => entry.id === change.card);
  if (!card) return undefined;
  if (change.kind === "reply") {
    const thread = home.threads[change.card];
    if (!thread) return undefined;
    const ahead = pending.filter(
      ({ intent }) => isReply(intent) && intent.card === change.card,
    ).length;
    return { id, at, state: "sent", intent: { ...change, before: captainWords(thread) + ahead } };
  }
  const { action, corner, ...intent } = change;
  if (intent.kind === "seen" || intent.kind === "bringBack")
    return { id, at, state: "sent", intent };
  const effect = card.actions.find((entry) => entry.id === action)?.effect;
  if (effect?.kind === "open" && effect.target === "browser" && !effect.savedSignIn)
    return undefined;
  return {
    id,
    at,
    state: "sent",
    intent: {
      // The minus sends a close, which the home answers by putting the card aside (`Card.corner`).
      kind: corner && card.corner?.operation === "aside" ? "putAside" : intent.kind,
      card: card.id,
      lifecycle: card.lifecycleId,
      offer: card.offerId,
    },
  };
}

/** The presses drawn over the cards, in the order sent. */
export function cardIntents(presses: readonly Press[]): CardIntent[] {
  return presses.flatMap(({ intent }) => (isReply(intent) ? [] : [intent]));
}

/** The cards the window draws; the home's own list, itself, while no press is drawn over it. */
export function drawnCards(cards: Card[], presses: readonly Press[]): Card[] {
  const intents = cardIntents(presses);
  return intents.length > 0 ? foldCards(cards, intents) : cards;
}

/** A thread's line: one of the home's messages, or a reply on its way there. */
export type ThreadLine = CardMessage & Pick<ReplyLine, "pictures"> & { sending?: true };

/** The thread the window draws; the home's own, itself, while no reply waits under it. */
export function drawnThread(
  cardId: string,
  messages: ThreadLine[],
  presses: readonly Press[],
): ThreadLine[] {
  const waiting = presses.flatMap(({ id, at, intent }): ThreadLine[] =>
    isReply(intent) && intent.card === cardId
      ? // The home numbers its messages from one, so no line of its own has this id.
        [{ ...intent.line, id: -id, cardId, who: "captain", at, sending: true }]
      : [],
  );
  return waiting.length > 0 ? [...messages, ...waiting] : messages;
}
