import type { CardPlaces } from "@shared/cardPlace";
import { type Card, onStage } from "@shared/cards";
import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import type { VoiceMovePlace } from "@shared/liveVoice";
import { VOICE_MOVE_REFUSALS, type VoiceMove } from "@shared/voiceMoves";
import { bringForwardHeld } from "../app/bringForwardHeld";
import { cardSearchRefusal } from "../app/cardSearchRows";
import { cardReadyForCommands, scrollShownCard } from "../app/cardStage";
import { runWindowCommand, windowCommandRefusal } from "../app/shellCommands";
import { type CenterView, centerView, shownEntry } from "../app/stack";
import { cardsPutAside } from "../app/stackActions";
import { type ShellState, useShellStore } from "../app/store";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import { isCardOverlayPage } from "../overlay/overlayPage";

/** What a voice move came to in this window: refused in the window's words, or ran. */
export type VoiceMoveRun =
  | { ran: false; refusal: string }
  /**
   * It ran; `target` is the card it brings to the front, `from` where that card stood,
   * `leaves` the card it puts aside and `brings` the cards it brings back, which move
   * only once the home saved them and the window read the cards again.
   */
  | {
      ran: true;
      view?: CenterView;
      column?: CenterView;
      target?: string;
      from?: VoiceMovePlace;
      leaves?: string;
      brings?: string[];
    };

const refused = (refusal: string): VoiceMoveRun => ({ ran: false, refusal });
const RAN: VoiceMoveRun = { ran: true };
/** The window's refusals are catalog words; served to the voice, they stay English (docs/i18n.md). */
const english = <T>(word: () => T): T => inLanguage(SOURCE_LANGUAGE, word);

/**
 * A call's voice moving through this window's cards (docs/live-voice.md,
 * "Moving through the cards"): the window's command refusals still apply.
 * The voice names a specific view, so it presses the switch segment rather
 * than toggling the saved preference with the keyboard command.
 */
export async function runVoiceMove(
  move: VoiceMove,
  card: string | undefined,
  value?: string,
): Promise<VoiceMoveRun> {
  if (move === "cards.view" && isCardOverlayPage())
    return refused(VOICE_MOVE_REFUSALS.noViewSwitch);
  // Settings refuses every stack move, and no key of the voice's closes it: a move
  // returns the window to its cards first, so a call never needs a hand to get back.
  if (useShellStore.getState().view !== "home") useShellStore.getState().setView("home");
  // A message field's own keys page the card; the voice reaches the stage's scroll directly.
  if (move === "message.scroll-card-down" || move === "message.scroll-card-up")
    return scrollShownCard(move === "message.scroll-card-down" ? 1 : -1)
      ? RAN
      : refused(VOICE_MOVE_REFUSALS.scrollsNoFurther);
  // Go to a card opens command search to type in; the voice names the card instead,
  // and reaches a card off the stack too.
  if (move === "cards.go-to") return goToCard(card ?? "");
  const refusal = english(() => windowCommandRefusal(move));
  if (refusal !== null) return refused(refusal);
  if (move === "cards.view") {
    if (value !== "list" && value !== "stack" && value !== "conversation")
      return refused(VOICE_MOVE_REFUSALS.sayWhichView);
    const before = useShellStore.getState();
    before.showView(value);
    const after = useShellStore.getState();
    return {
      ran: true,
      view: centerView(after),
      ...(after.columnFocus.seq !== before.columnFocus.seq
        ? { column: after.columnFocus.view }
        : {}),
    };
  }
  // The voice only brings cards back: on a full stage the key would put every card aside.
  if (move === "cards.minimize-all") {
    const shell = useShellStore.getState();
    const brings = cardsPutAside(shell).map((card) => card.id);
    if (brings.length === 0) return refused(VOICE_MOVE_REFUSALS.nothingPutAside);
    shell.bringBackEveryCard();
    return { ran: true, brings };
  }
  const leaves = move === "cards.minimize" ? shownEntry(useShellStore.getState())?.id : undefined;
  runWindowCommand(move, "voice");
  return leaves === undefined ? RAN : { ran: true, leaves };
}

/** Whether every card in `ids` has left the put-aside list, as a bring-back saves them. */
export function broughtBack(ids: readonly string[]): boolean {
  return !cardsPutAside(useShellStore.getState()).some((card) => ids.includes(card.id));
}

/** Whether the card in front is still drawing, when the window's commands wait for it. */
export function shownCardArriving(): boolean {
  const shell = useShellStore.getState();
  const id = shownEntry(shell)?.id;
  return id !== undefined && !cardReadyForCommands(shell, id);
}

/** The words a title is matched by: lowercase, letters and digits of any script. */
function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Where every open card stands, with the rows automation cards draw, which the
 * window's own list leaves out; nothing when the home cannot say, and the
 * voice then reaches only the window's cards.
 */
async function placesNow(): Promise<CardPlaces | undefined> {
  try {
    return await window.infinitary.cards.places();
  } catch {
    return undefined;
  }
}

/**
 * Brings forward the open card whose title holds most of the spoken words,
 * wherever it stands (docs/live-voice.md, "Moving through the cards"): on the
 * stack it is shown, put aside it comes back through the minus's own request,
 * held back by the project focus it is let through, and a row brings the
 * automation card drawing it. A crewmate's card held for its close-out comes
 * forward through the bring forward request; one waiting for its author's
 * answer or its change's merge moves nothing, and the voice hears where it is.
 * The first card in the window's card list wins a tie, then the rows.
 */
async function goToCard(spoken: string): Promise<VoiceMoveRun> {
  const said = wordsOf(spoken);
  if (said.length === 0) return refused(VOICE_MOVE_REFUSALS.sayWhichCard);
  const placed = await placesNow();
  const shell = useShellStore.getState();
  const placeOf = new Map(placed?.places.map((entry) => [entry.id, entry.place]));
  let best: { card: Card; score: number } | undefined;
  for (const card of [...shell.cards, ...(placed?.rows ?? [])]) {
    if (card.ended) continue;
    const title = wordsOf(card.title);
    const score = said.filter((word) => title.some((part) => part.startsWith(word))).length;
    if (score > (best?.score ?? 0)) best = { card, score };
  }
  if (!best) return refused(VOICE_MOVE_REFUSALS.noTitleMatches(spoken.trim()));
  const named = placeOf.get(best.card.id);
  // The views draw a row only inside its automation card, so the voice goes to that card.
  const card =
    named?.place === "inside"
      ? shell.cards.find((open) => open.id === named.holder && !open.ended)
      : best.card;
  if (!card) return refused(VOICE_MOVE_REFUSALS.noTitleMatches(spoken.trim()));
  const place = named?.place === "inside" ? named.holderPlace : named;
  const refusal = english(() => cardSearchRefusal(card, shell.thisMac));
  if (refusal !== null) return refused(refusal);
  if (!onStage(card)) {
    const wait = place?.place === "waiting" ? place.wait : undefined;
    // Bring forward releases only a crewmate's own card early (`CardRelease.shown`);
    // any other close-out waits for its writer's turn to end.
    if (wait?.for === "close-out" && card.author === "crewmate") return showHeld(card, shell);
    return refused(
      wait?.for === "merge"
        ? VOICE_MOVE_REFUSALS.waitsForItsMerge(card.title)
        : wait?.for === "close-out"
          ? VOICE_MOVE_REFUSALS.waitsForATurnEnd(card.title, wait.writer.kind)
          : VOICE_MOVE_REFUSALS.waitsOnItsAuthor(card.title),
    );
  }
  const from: VoiceMovePlace | undefined = card.minimized
    ? "aside"
    : shell.heldBackCardIds.includes(card.id)
      ? "held-back"
      : undefined;
  if (!shell.focusCard(card.id)) return refused(VOICE_MOVE_REFUSALS.noTitleMatches(spoken.trim()));
  return { ran: true, target: card.id, ...(from ? { from } : {}) };
}

/** A crewmate's card held for its close-out, brought forward as command search brings it. */
async function showHeld(card: Card, shell: ShellState): Promise<VoiceMoveRun> {
  const mac = shell.thisMac;
  if (isView(mac) && changesOff(mac)) return refused(english(() => changesOffWords(mac)));
  // A card the home kept waiting would otherwise answer ran with another card in front.
  if (!(await bringForwardHeld(card.id)))
    return refused(VOICE_MOVE_REFUSALS.notBroughtForward(card.title));
  return { ran: true, target: card.id };
}
