import type { ProtocolState } from "./pageProtocol";
import { pointerArrives } from "./pointerArrival";
import type { SessionSend } from "./taskBrowserFrames";
import type { ProtocolSend } from "./wheelScroll";

/**
 * The sharp still of a resting page (docs/task-browser.md, "Pictures for a
 * small view"). The picture stream always sends one pixel per point, so the
 * browser's own screenshot takes it, scaled as it is drawn: the page sees no
 * resize and no other pixel ratio. While it runs the browser holds the
 * page's layout and puts back at its end the one it found, so a resize sent
 * meanwhile would be lost, and a press goes by the page as the still draws it,
 * to a wrong place or to a frame from another site (`./pointerArrival.ts`).
 * So a still and each of these wait for one another.
 */

/** The watched page's pictures: sharp enough to read, small enough to stream. */
export const WATCH_QUALITY = 80;
/** A still's pixels per point. */
const STILL_SCALE = 2;
/** How long a resize, an input or a crewmate's picture waits for a still, and a still for the stream after it: each takes well under this unless the page is stopped. */
const STILL_WAIT_MS = 1_000;
/** How long after a still the browser may yet send the pointer by the page as the still drew it: 25 ms at most where it was measured, on busy Macs too. */
const STRAYS_MS = 500;
/** How long a still keeps the page's stream stopped. Longer than an input waits (`STILL_WAIT_MS`): a stream started beside a slow still would catch it. */
const STILL_HELD_MS = 5_000;
/** When a still the browser never answered is given up. A page busy with its own script answers once it is done, and asking again before that would only queue there. */
const STILL_LOST_MS = 60_000;

/**
 * Waits until no still runs, but not long: a page stopped on a dialog may
 * never finish one. Nothing to wait for when none runs, so a caller goes on
 * at once and no still slips in before it.
 */
export function stillDone(state: ProtocolState): Promise<void> | undefined {
  const { still } = state;
  if (!still) return undefined;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, STILL_WAIT_MS);
    void still.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Runs what a still would spoil, never beside one: a crewmate's picture. */
export async function besideStill<T>(state: ProtocolState, take: () => Promise<T>): Promise<T> {
  const waiting = stillDone(state);
  if (waiting) await waiting;
  return holdingStill(state, take);
}

/** Runs what already waited for a still, at once, and keeps the next still until it ends. */
function holdingStill<T>(state: ProtocolState, take: () => Promise<T>): Promise<T> {
  const taking = take();
  const ended = taking
    .catch(() => undefined)
    .then(() => {
      state.besideStill.delete(ended);
    });
  state.besideStill.add(ended);
  return taking;
}

/** Whether a protocol command is an input: a press, a key, a wheel or typed words. */
export function isInput(method: string): boolean {
  return method.startsWith("Input."); // i18n-exempt: the protocol's own name for its inputs
}

/** The pointer's events that act on what is under it; a plain move only shows where it is. */
const POINTER_ACTS = ["mousePressed", "mouseReleased", "mouseWheel"];

/**
 * For how long yet the browser may send this input by the layout a still left
 * it. Only a page with frames from other sites has another document to send
 * it to.
 */
function strayFor(state: ProtocolState, params: Record<string, unknown> | undefined): number {
  if (!state.strayUntil || !POINTER_ACTS.includes(String(params?.type))) return 0;
  return state.frames.sessions().length > 0 ? Math.max(0, state.strayUntil - Date.now()) : 0;
}

/**
 * The page's protocol with every input kept from a still, the captain's and
 * the crewmate's, and each press, release and wheel soon after one held until
 * the pointer arrives where it goes. Inputs go in the order they came: while
 * one waits, a later one waits behind it, so a release never overtakes its
 * press.
 */
export function inputsBesideStill(send: SessionSend, state: ProtocolState): SessionSend {
  let last: Promise<void> | undefined;
  /** The mouse buttons held once every input sent has arrived. */
  let held: string[] = [];
  return async <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T> => {
    if (!isInput(method)) return send<T>(method, params, sessionId);
    const go = (): Promise<T> => {
      if (params?.type === "mousePressed") held = [...held, String(params.button)];
      if (params?.type === "mouseReleased") held = held.filter((each) => each !== params.button);
      return send<T>(method, params, sessionId);
    };
    const before = last ?? stillDone(state);
    if (!before && !strayFor(state, params)) return holdingStill(state, go);
    let sent = (): void => undefined;
    const turn = new Promise<void>((resolve) => {
      sent = resolve;
    });
    last = turn;
    await before;
    return holdingStill(state, async () => {
      const forMs = strayFor(state, params);
      if (forMs) {
        const point = { x: Number(params?.x), y: Number(params?.y) };
        await pointerArrives(send, state.frames, point, held, forMs);
      }
      const answer = go();
      if (last === turn) last = undefined;
      sent();
      return answer;
    });
  };
}

/**
 * The visible page at two pixels per point, or nothing when the page changed
 * its size or its document meanwhile, or never answered. Rejects when the
 * browser refuses it on a page that stayed. One the browser was taking as the
 * page's document was replaced is mostly never answered or refused, and now
 * and then answered after all. Chrome 159 left 54 of 144 asked for beside a
 * navigation unanswered and refused 64, the earliest 0.7 ms before the page
 * heard of the new document. So a new document ends the still at once, and one
 * heard of just after a refusal still counts.
 */
export async function takeStill(
  send: ProtocolSend,
  state: ProtocolState,
  after: {
    layOut: () => Promise<unknown>;
    drawn: () => Promise<unknown>;
    /** Asks for the page's stream again and calls `shown` at its first picture, or at once when nobody watches. */
    restream: (shown?: () => void) => Promise<unknown>;
  },
): Promise<string | undefined> {
  // Nothing is awaited when nothing runs, so whatever is asked for next finds this still.
  while (state.besideStill.size > 0) await Promise.all(state.besideStill);
  if (state.still) return undefined;
  let done = (): void => undefined;
  const still = new Promise<void>((resolve) => {
    done = resolve;
  });
  state.still = still;
  // For an input that stopped waiting for this still while it ran on.
  state.strayUntil = Date.now() + STILL_WAIT_MS + STRAYS_MS;
  const size = state.size;
  // The stream would catch the page drawn at the still's scale, and nothing on
  // that frame tells: the browser gives it the size the page has once the frame
  // reaches it, by then often the page's own.
  state.streamHeld = true;
  const letGo = (): void => {
    clearTimeout(held);
    if (state.still !== still) return;
    state.still = undefined;
    state.streamHeld = false;
    done();
  };
  // A busy page may take long to answer, so its watchers get the stream back in time.
  const held = setTimeout(() => {
    letGo();
    void after.restream().catch(() => undefined);
  }, STILL_HELD_MS);
  const layOut = () => after.layOut().catch(() => undefined);

  let lost = false;
  let lose = (): void => undefined;
  const losing = new Promise<undefined>((resolve) => {
    lose = () => {
      lost = true;
      // The browser gives the new document the lost still's scale. It takes
      // commands in order, so nothing waits here for a page that may not answer.
      void layOut();
      resolve(undefined);
    };
  });
  state.renewed = lose;
  const giveUp = setTimeout(lose, STILL_LOST_MS);
  const shoot = async (): Promise<string | undefined> => {
    if (state.watcher) await send("Page.stopScreencast").catch(() => undefined);
    const { cssVisualViewport: view } = await send<{
      cssVisualViewport: { pageX: number; pageY: number };
    }>("Page.getLayoutMetrics");
    // One asked for now would draw the new document at the still's scale, with nothing waiting for it.
    if (lost) return undefined;
    const { data } = await send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: WATCH_QUALITY,
      clip: {
        x: view.pageX,
        y: view.pageY,
        width: size.width,
        height: size.height,
        scale: STILL_SCALE,
      },
    });
    return data;
  };
  const shot = shoot();
  const data = await Promise.race([shot, losing]).catch(() => undefined);
  try {
    const beside = [...state.besideStill];
    const settle = async (): Promise<void> => {
      // One that stopped waiting for this still ran beside it. A resize was
      // undone as the still ended; a picture may leave the page at the still's scale.
      await Promise.all(beside);
      if (beside.length > 0 || state.size !== size) await layOut();
      // Until the page is drawn at its own scale again, a stream's first frame
      // is one scaled down from the still.
      await after.drawn();
    };
    if (!lost) await Promise.race([settle(), losing]);
    clearTimeout(giveUp);
    if (lost) {
      // What ran beside the still, or an answer after all, puts back the layout
      // it found. Each on its own: the lost still itself may never end.
      for (const one of [shot, ...beside]) void one.then(layOut, layOut);
    }
    // The page drew its frames, and the browser may put them together later.
    state.strayUntil = Date.now() + STRAYS_MS;
    letGo();
    // What the page drew meanwhile reached no stream, and a page that rests
    // again draws no other frame. The still is answered only after the stream's
    // next picture, so whoever pairs the two sees a page that changed around
    // it, such as one just loaded, which may take longer to draw its first.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, lost ? STILL_HELD_MS : STILL_WAIT_MS);
      const shown = (): void => {
        clearTimeout(timer);
        resolve();
      };
      void after.restream(shown).catch(shown);
    });
  } finally {
    if (state.renewed === lose) state.renewed = undefined;
  }
  // It has ended by now, and a refusal is the caller's to know.
  if (!lost) await shot;
  return state.size === size ? data : undefined;
}
