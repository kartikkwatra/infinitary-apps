import type { OpeningContact } from "@shared/browserOpening";

/**
 * What the opening screen says (docs/browser-door.md, "The opening screen"),
 * decided from what happened so far and nothing else, so every order of
 * events can be tried (`openingState.bounded.test.ts`).
 */

export const COUNT_AFTER_MS = 3_000;
export const SILENT_AFTER_MS = 10_000;
/** How long a press of Try again reads as trying before the screen says out of reach again. */
export const TRYING_MS = 3_000;
/** A longer gap between two events is a page that slept or was busy, not a computer that kept silent. */
export const SLEPT_AFTER_MS = 2_000;

export type OpeningEvent = OpeningHappening & { at: number };
export type OpeningHappening =
  | { t: "tick" }
  | { t: "arrived"; path: string }
  | { t: "failed" }
  /** The door answered the screen's own small request, or did not. */
  | { t: "heard" }
  | { t: "missed" }
  | { t: "contact"; contact: OpeningContact }
  | { t: "control-off" }
  | { t: "offline" }
  | { t: "online" }
  | { t: "pressed" }
  | { t: "says"; words: string | null }
  | { t: "asks" }
  | { t: "ends"; words: string }
  | { t: "readable" };

export type OpeningState = {
  readonly openedAt: number;
  readonly now: number;
  readonly answeredAt: number;
  /** Each file of the page the door named, with the bytes it sends for it. */
  readonly files: ReadonlyMap<string, number>;
  readonly arrived: ReadonlySet<string>;
  readonly failed: boolean;
  /** `unknown` until the bridge runs and dials. */
  readonly contact: OpeningContact | "unknown";
  readonly controlOff: boolean;
  readonly offline: boolean;
  /** The door did not answer the screen's newest request. */
  readonly missed: boolean;
  readonly pressedAt: number | null;
  readonly says: string | null;
  readonly asks: boolean;
  readonly ends: string | null;
  readonly readable: boolean;
  /** Only a fresh page helps, so the page starts over at the door's next answer. */
  readonly startsOver: "no" | "at-an-answer" | "now";
};

export type OpeningView =
  | { say: "reaching" }
  | { say: "cards" }
  | { say: "downloading"; bytes: number; of: number }
  | { say: "away"; why: "silent" | "offline"; trying: boolean }
  | { say: "part-missing"; trying: boolean }
  | { say: "control-off"; trying: boolean }
  /** `last`: the page says no more after them. */
  | { say: "words"; words: string; last: boolean }
  | { say: "form" };

export function openingAt(at: number, files: ReadonlyMap<string, number>): OpeningState {
  return {
    openedAt: at,
    now: at,
    answeredAt: at,
    files,
    arrived: new Set(),
    failed: false,
    contact: "unknown",
    controlOff: false,
    offline: false,
    missed: false,
    pressedAt: null,
    says: null,
    asks: false,
    ends: null,
    readable: false,
    startsOver: "no",
  };
}

const waitsForFiles = (state: OpeningState) => state.arrived.size < state.files.size;

export function afterEvent(before: OpeningState, event: OpeningEvent): OpeningState {
  const state = nextState(before, event);
  // While the page pairs, its link's code is nowhere but in the bridge, and a fresh page would lose it.
  const pairs = state.says !== null || state.asks;
  // Asked before the bridge ran: it runs now, and dials by itself.
  const settled = !state.failed && (event.t === "contact" || event.t === "control-off");
  // An answer still under way must not reload a window that can be read, or the page's last words.
  return pairs || settled || stands(state) || state.ends !== null
    ? { ...state, startsOver: "no" }
    : state;
}

/** The window is drawn, with every style sheet the page named: without one it would stand unstyled. */
const stands = (state: OpeningState) =>
  state.readable &&
  [...state.files.keys()].every((path) => !path.endsWith(".css") || state.arrived.has(path));

function nextState(before: OpeningState, event: OpeningEvent): OpeningState {
  const { at } = event;
  const slept = at - before.now > SLEPT_AFTER_MS ? at - before.now : 0;
  const state = { ...before, now: at, answeredAt: before.answeredAt + slept };
  const answered = { ...state, answeredAt: at, offline: false };
  switch (event.t) {
    case "tick":
      return state;
    case "arrived":
      return state.files.has(event.path)
        ? { ...answered, missed: false, arrived: new Set([...state.arrived, event.path]) }
        : state;
    case "failed":
      return { ...state, failed: true };
    case "heard": {
      // Once the connection dials, only its own answer says the computer can be used.
      const heard = state.contact === "reaching" ? { ...state, offline: false } : answered;
      return {
        ...heard,
        missed: false,
        startsOver: state.startsOver === "no" ? "no" : "now",
      };
    }
    case "missed":
      return {
        ...state,
        missed: true,
        startsOver: state.failed ? "at-an-answer" : state.startsOver,
      };
    case "contact":
      if (event.contact === "in-reach")
        return { ...answered, missed: false, contact: "in-reach", controlOff: false, says: null };
      return {
        ...state,
        contact: "reaching",
        says: null,
        // The computer answered for as long as the connection stood.
        answeredAt: state.contact === "in-reach" ? at : state.answeredAt,
      };
    case "control-off":
      return { ...answered, contact: "reaching", controlOff: true, says: null };
    case "offline":
      return { ...state, offline: true };
    case "online":
      return { ...state, offline: false, answeredAt: at };
    case "pressed":
      return {
        ...state,
        pressedAt: at,
        startsOver:
          state.failed || (state.contact === "unknown" && waitsForFiles(state))
            ? "at-an-answer"
            : state.startsOver,
      };
    case "says":
      return { ...state, says: event.words, asks: false };
    case "asks":
      return { ...state, says: null, asks: true };
    case "ends":
      return { ...state, ends: event.words };
    case "readable":
      return { ...state, readable: true };
  }
}

/** What the screen shows, or null once the window stands in its place. */
export function openingView(state: OpeningState): OpeningView | null {
  if (state.ends !== null) return { say: "words", words: state.ends, last: true };
  if (stands(state)) return null;
  if (state.asks) return { say: "form" };
  const trying = state.pressedAt !== null && state.now - state.pressedAt < TRYING_MS;
  if (state.offline) return { say: "away", why: "offline", trying };
  if (state.failed)
    return state.missed ? { say: "away", why: "silent", trying } : { say: "part-missing", trying };
  if (state.controlOff) return { say: "control-off", trying };
  if (state.now - state.answeredAt >= SILENT_AFTER_MS)
    return { say: "away", why: "silent", trying };
  if (state.says !== null) return { say: "words", words: state.says, last: false };
  if (waitsForFiles(state) && state.now - state.openedAt >= COUNT_AFTER_MS) {
    let bytes = 0;
    let of = 0;
    for (const [path, size] of state.files) {
      of += size;
      if (state.arrived.has(path)) bytes += size;
    }
    return { say: "downloading", bytes, of };
  }
  return state.contact === "in-reach" ? { say: "cards" } : { say: "reaching" };
}
