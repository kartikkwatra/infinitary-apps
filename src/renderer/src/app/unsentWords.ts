import { pageQueue } from "../cards/markedPictures";
import { homeCardsOf, lostPressCarries } from "./predictedCards";
import { type ShellState, useShellStore } from "./store";
import { notesTaken, wordsTaken } from "./takenDrafts";

/**
 * Whether this window holds words not yet sent: a dictation still recording
 * or becoming words, whichever field it goes to; the message box's words,
 * pictures, pastes or files; or a reply under a card with its words, notes,
 * the note being written, pastes, files or pictures typed here, while the
 * card is still in this window's stack; and all of these while they are on
 * their way, until the first mate's computer answers, since a refusal puts
 * them back. A card's words and notes this window took from another window
 * were typed there and are kept at the first mate's computer
 * (./takenDrafts.ts). Every update that ends this window's program
 * waits while any of its windows holds some (docs/alpha.md, "Words not yet
 * sent"), so a restart never takes what someone is saying or writing.
 */
export function holdsUnsentWords(state: ShellState): boolean {
  // A card answered or withdrawn elsewhere left the stack, and what it held
  // here shows in no field. A card only pressed here may come back, so the
  // home's list says which are open. A crewmate's message box and its page's
  // notes have no card: they show until their task closes.
  const open = new Set(homeCardsOf(state).map((card) => card.id));
  const page = pageQueue("");
  const shows = (owner: string) =>
    open.has(owner) ||
    (owner.startsWith(page) && (state.openTaskIds?.has(owner.slice(page.length)) ?? true));
  const shown = <T>(held: Record<string, T>) =>
    Object.entries(held).filter(([owner]) => shows(owner));
  const writing = state.annotationPick;
  return (
    // Nothing of a dictation is in any field until its words land there.
    state.recording ||
    state.transcribing ||
    state.sendingMessages > 0 ||
    Object.keys(state.sendingReplies).length > 0 ||
    Object.values(state.pendingCardActions).some((press) => press.carries) ||
    lostPressCarries(state) ||
    state.inputText.trim() !== "" ||
    state.attachments.length > 0 ||
    state.pastes.length > 0 ||
    state.attachedFiles.length > 0 ||
    shown(state.replyDrafts).some(
      ([cardId, draft]) => draft.trim() !== "" && !wordsTaken(cardId, draft),
    ) ||
    shown(state.replyNotes).some(
      ([cardId, notes]) => notes.length > 0 && !notesTaken(cardId, notes),
    ) ||
    (writing !== null && shows(writing.cardId) && writing.note.comment.trim() !== "") ||
    shown(state.replyPastes).some(([, pastes]) => pastes.length > 0) ||
    shown(state.replyFiles).some(([, files]) => files.length > 0) ||
    shown(state.replyImages).some(([, images]) => images.length > 0)
  );
}

/** Tells the main process each time this window starts or stops holding unsent words. */
export function followUnsentWords(): () => void {
  let told: boolean | null = null;
  const tell = () => {
    const holds = holdsUnsentWords(useShellStore.getState());
    if (holds === told) return;
    told = holds;
    // A refused tell misses nothing: the app goes on as nobody wrote anything.
    void window.infinitary.update.unsent(holds).catch(() => undefined);
  };
  tell();
  return useShellStore.subscribe((state) => {
    // A lost reply leaves the ledger just before its words go back in the field: told in between,
    // an update would end the app on them.
    if (told && !holdsUnsentWords(state)) queueMicrotask(tell);
    else tell();
  });
}
