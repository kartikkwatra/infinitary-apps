import type { CallEnd, CallLive, CallState } from "@shared/liveVoice";
import { create } from "zustand";
import { isHeldEntry, shownEntry } from "../app/stack";
import { useShellStore } from "../app/store";
import { setCallLevels } from "../voice/callLevels";
import { readMicAccess, settledMicLine } from "../voice/micAccess";
import { CallCapture, CallPlayback } from "./callAudio";
import { type CallCaption, type Captions, captioned, NO_CAPTIONS } from "./callCaption";
import { broughtBack, runVoiceMove, shownCardArriving } from "./voiceMove";

/**
 * The window's side of a call with the first mate (docs/live-voice.md): it
 * starts and ends the call, sends the microphone, plays the voice, names
 * the card in front whenever it changes, and runs the voice's moves on its
 * cards. It draws nothing; the call's
 * look reads `useCallStore`, the one place the window keeps a call.
 */

/**
 * Why a call is over without the captain ending it, as the line under the
 * message box says it: a call that was on dropped, or one could not start.
 */
export type CallProblem = "dropped" | "not-started" | "unavailable" | "busy";

export type CallView = {
  callId: string | null;
  /** `connecting` until the voice answers, the microphone is open and the speakers play. */
  state: CallState | "idle";
  /** When the call came on, on `performance.now()`'s clock: the timer counts from here. */
  liveAt: number | null;
  problem: CallProblem | null;
  caption: CallCaption | null;
  /** Requests the voice sent to the first mate that have no answer yet. */
  working: number;
  muted: boolean;
  /** The dictation key is held while muted: the microphone is open until it comes up. */
  heldOpen: boolean;
  /**
   * The button the voice got ready on a card, lit while it waits for the
   * captain's yes to its read-back (docs/live-voice.md, "Buttons held for the
   * click").
   */
  armed: { cardId: string; actionId: string } | null;
};

const IDLE: CallView = {
  callId: null,
  state: "idle",
  liveAt: null,
  problem: null,
  caption: null,
  working: 0,
  muted: false,
  heldOpen: false,
  armed: null,
};

export const useCallStore = create<CallView>(() => IDLE);

export const callOn = (call: Pick<CallView, "state">): boolean => call.state !== "idle";

/** Whether what the captain says now goes to the first mate, once the call is on. */
export const microphoneOpen = (call: Pick<CallView, "muted" | "heldOpen">): boolean =>
  !call.muted || call.heldOpen;

/**
 * One press of Call, from its start to its end. Everything it holds is
 * given back by `finish`, and every answer it waits for finds it here, so an
 * answer that comes after the hang-up opens nothing.
 */
type Attempt = {
  id: string | null;
  /** Why it ended, once it has; `hung-up` only when the captain ended it here. */
  over: CallEnd | null;
  captions: Captions;
  capture: CallCapture | null;
  playback: CallPlayback;
  unhear: () => void;
  unfollow: () => void;
};

let current: Attempt | null = null;
/**
 * Settles once the newest start has its answer. The core holds one call at a
 * time, so a call started right after a hang-up waits for the hung-up one's
 * answer, and the first state pushed after a start is always that start's.
 */
let answered: Promise<unknown> = Promise.resolve();

/** The card in front, as the composer names it: none while a held entry or no card shows. */
function cardInFront(): string | undefined {
  const entry = shownEntry(useShellStore.getState());
  return entry && !isHeldEntry(entry) ? (entry.pastCardId ?? entry.id) : undefined;
}

function tellEnd(callId: string): void {
  void window.infinitary.voice.callEnd(callId).catch(() => {});
}

function caption(call: Attempt, event: Parameters<typeof captioned>[1]): void {
  call.captions = captioned(call.captions, event);
  if (useCallStore.getState().caption !== call.captions.shown)
    useCallStore.setState({ caption: call.captions.shown });
}

function heard(call: Attempt, live: CallLive): void {
  if (call.id === null) {
    if (live.kind !== "state" || live.state !== "connecting") return;
    call.id = live.callId;
    // Hung up before the core had named the call: it ends as soon as it has a name.
    if (call.over) tellEnd(live.callId);
    else useCallStore.setState({ callId: live.callId });
    return;
  }
  if (call.over || live.callId !== call.id) return;
  if (live.kind === "audio") call.playback.play(live.pcm);
  else if (live.kind === "cut") call.playback.cut();
  else if (live.kind === "working") {
    useCallStore.setState({ working: live.open });
    if (live.open === 0) caption(call, { kind: "answered" });
  } else if (live.kind === "words")
    caption(call, { kind: live.who === "captain" ? "heard" : "said", text: live.text });
  else if (live.kind === "move") move(call, live);
  else if (live.kind === "armed")
    useCallStore.setState({
      armed: live.cardId && live.actionId ? { cardId: live.cardId, actionId: live.actionId } : null,
    });
  else if (live.kind === "browser")
    // A hand-off the voice pressed opens the task's page as the button's click does.
    useShellStore.getState().openBrowserView(live.browser.taskId, {
      cardId: live.browser.cardId,
      session: live.browser.session,
      generation: live.browser.generation,
    });
  else if (live.kind === "state" && live.state === "ended") finish(call, live.ended ?? "failed");
}

/**
 * Runs a move the voice made on this window's cards and says what it came
 * to, with the card in front once the stage has drawn the move.
 */
function move(call: Attempt, live: Extract<CallLive, { kind: "move" }>): void {
  // Moves spoken one after another land while the card the last one brought up still
  // draws, which the window's commands refuse; the voice's move waits for it instead.
  // Settings draws no cards: the window returns to them first, and the stage that then
  // mounts reads as a card still arriving, so the same wait covers it.
  const shell = useShellStore.getState();
  if (shell.view !== "home") shell.setView("home");
  const started = Date.now();
  const when = () => {
    if (call.over) return;
    if (shownCardArriving() && Date.now() - started < ARRIVAL_WAIT_MS)
      setTimeout(when, TARGET_POLL_MS);
    else void ranMove(call, live);
  };
  when();
}

async function ranMove(call: Attempt, live: Extract<CallLive, { kind: "move" }>): Promise<void> {
  const api = window.infinitary.voice;
  const run = await runVoiceMove(live.move, live.card, live.value);
  if (call.over) return;
  if (!run.ran) {
    void api
      .callMoved(live.callId, live.moveId, { ran: false, refusal: run.refusal })
      .catch(() => {});
    return;
  }
  const from = run.from ? { from: run.from } : {};
  let answered = false;
  const answer = () => {
    if (answered || call.over) return;
    answered = true;
    const cardId = cardInFront() ?? null;
    const view = run.view ? { view: run.view, ...(run.column ? { column: run.column } : {}) } : {};
    void api
      .callMoved(live.callId, live.moveId, { ran: true, cardId, ...from, ...view })
      .catch(() => {});
  };
  const { target, leaves, brings } = run;
  if (target !== undefined || leaves !== undefined || brings !== undefined) {
    // A go-to's answer waits for its card to reach the front. A card put aside, brought back
    // from aside by a go-to or brought back with every card moves only once the home saved it
    // and the window read the cards again, so those answers wait for that, up to a limit.
    const landed = () =>
      target !== undefined
        ? cardInFront() === target
        : leaves !== undefined
          ? cardInFront() !== leaves
          : broughtBack(brings ?? []);
    const started = Date.now();
    const check = () => {
      if (landed() || Date.now() - started >= TARGET_WAIT_MS) answer();
      else setTimeout(check, TARGET_POLL_MS);
    };
    check();
    return;
  }
  // A page settles the stage's front entry by the next frame.
  // A window in the background draws no frames, so a short timer answers then.
  requestAnimationFrame(() => requestAnimationFrame(answer));
  setTimeout(answer, MOVE_SETTLE_MS);
}

/** The longest a move's answer waits for the stage to draw it. */
const MOVE_SETTLE_MS = 120;
/** The longest a go-to's, put-aside's or bring-back's answer waits for the cards to move, below the core's own wait. */
const TARGET_WAIT_MS = 2_000;
const TARGET_POLL_MS = 40;
/** The longest a move waits for the card in front to finish drawing before it runs. */
const ARRIVAL_WAIT_MS = 1_500;

/**
 * What the line under the message box says of this end; nothing for the
 * captain's own, nor while no model is picked, since Settings opens instead.
 * `listener-gone` reaches a window only when its connection to the first
 * mate's computer dropped, so it reads as the dropped call it is.
 */
function problemOf(reason: CallEnd, wasLive: boolean): CallProblem | null {
  if (reason === "hung-up" || reason === "no-model") return null;
  if (reason === "unavailable" || reason === "busy") return reason;
  return wasLive ? "dropped" : "not-started";
}

/** Ends the call in this window, whoever ended it: the microphone and the voice stop here and now. */
function finish(call: Attempt, reason: CallEnd): void {
  if (call.over) return;
  call.over = reason;
  call.capture?.stop();
  call.playback.stop();
  call.unfollow();
  // Unnamed yet, it still listens for its name, to end the call the core is opening.
  if (call.id !== null) call.unhear();
  current = null;
  setCallLevels(null);
  useCallStore.setState({
    ...IDLE,
    problem: problemOf(reason, useCallStore.getState().state === "live"),
  });
}

/** Names the card in front to the call whenever it changes, and lets a new round take the caption's place. */
function follow(call: Attempt, cardAtStart: string | undefined): void {
  let lastCard = cardAtStart;
  let lastRound = useShellStore.getState().lastTurnSeq;
  const look = () => {
    const card = cardInFront();
    if (card !== lastCard) {
      lastCard = card;
      if (call.id) void window.infinitary.voice.callCard(call.id, card ?? null).catch(() => {});
    }
    const { lastTurnSeq, lastTurn } = useShellStore.getState();
    if (lastTurnSeq === lastRound) return;
    lastRound = lastTurnSeq;
    caption(call, { kind: "round", spoken: lastTurn?.spoken === true });
  };
  call.unfollow = useShellStore.subscribe(look);
  // A card that came to the front while the call was connecting.
  look();
}

/** Starts a call; answers why it could not start, or null once it is on or was hung up. */
export async function startCall(): Promise<CallEnd | null> {
  if (current) return null;
  const call: Attempt = {
    id: null,
    over: null,
    captions: NO_CAPTIONS,
    capture: null,
    playback: new CallPlayback(),
    unhear: () => {},
    unfollow: () => {},
  };
  current = call;
  useCallStore.setState({ ...IDLE, state: "connecting" });
  const before = answered;
  const place = (async () => {
    await before;
    if (call.over) return null;
    const api = window.infinitary.voice;
    // Listen before starting: the call's first pushes can arrive before its answer.
    call.unhear = api.onCall((live) => heard(call, live));
    const cardId = cardInFront();
    const started = await api
      .callStart(cardId ? { cardId } : {})
      .catch(() => ({ started: false as const, reason: "failed" as const }));
    return { started, cardId };
  })();
  answered = place;
  const placed = await place;
  if (!placed) return null;
  const { started, cardId } = placed;
  if (!started.started) {
    // The call's own end may arrive before this answer, and is no hang-up.
    const hungUp = call.over === "hung-up";
    call.unhear();
    finish(call, started.reason);
    return hungUp ? null : started.reason;
  }
  if (call.over) {
    call.unhear();
    tellEnd(started.callId);
    return null;
  }
  call.id = started.callId;
  useCallStore.setState({ callId: started.callId });
  follow(call, cardId);
  await openMicrophone(call, started.callId);
  return null;
}

/**
 * Opens the microphone, then the speakers, and says the call is on once the
 * speakers play, so the person hears the voice's first reply. The microphone
 * sends nothing until then, so the voice answers nothing the person could not
 * hear. The speakers open second: opening the microphone can move a
 * headset to its call profile, which reopens its sound.
 */
async function openMicrophone(call: Attempt, callId: string): Promise<void> {
  const api = window.infinitary.voice;
  const capture = new CallCapture((pcm) => {
    void api.callAudio(callId, pcm).catch(() => {});
  }, false);
  call.capture = capture;
  setCallLevels(() => ({
    captain: capture.level,
    firstMate: call.playback.level,
    speaking: call.playback.speaking,
  }));
  try {
    await capture.start();
  } catch {
    if (call.over) return;
    tellEnd(callId);
    finish(call, "failed");
    // The computer keeps the microphone shut: its own line says where to open it.
    const line = settledMicLine(await readMicAccess());
    if (!line || current) return;
    useCallStore.setState({ problem: null });
    useShellStore.setState({ voiceNotice: { kind: "mic", line }, voiceField: null });
    return;
  }
  if (call.over) return;
  const played = await call.playback.open();
  if (call.over) return;
  if (!played) {
    tellEnd(callId);
    finish(call, "failed");
    return;
  }
  useCallStore.setState({ state: "live", liveAt: performance.now() });
  capture.setOpen(microphoneOpen(useCallStore.getState()));
}

export function endCall(): void {
  const call = current;
  if (!call) return;
  if (call.id !== null) tellEnd(call.id);
  finish(call, "hung-up");
}

function setMicrophone(next: Partial<Pick<CallView, "muted" | "heldOpen">>): void {
  if (!current) return;
  useCallStore.setState(next);
  const call = useCallStore.getState();
  current.capture?.setOpen(call.state === "live" && microphoneOpen(call));
}

/** Mute, or open the microphone again. It may be pressed while the call connects. */
export function toggleMute(): void {
  setMicrophone({ muted: !useCallStore.getState().muted, heldOpen: false });
}

/** The dictation key held while muted: the microphone is open until it comes up. */
export function holdMicrophoneOpen(held: boolean): void {
  setMicrophone({ heldOpen: held && useCallStore.getState().muted });
}

/** Takes the line under the message box down. */
export function dismissCallProblem(): void {
  if (useCallStore.getState().problem) useCallStore.setState({ problem: null });
}
