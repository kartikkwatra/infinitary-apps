import type { CaptureStarted } from "../../../src/shared/capture";
import type { FrameMessage } from "../../../src/shared/plugins/bridge";
import type { CaptureAnswer, CaptureAsk, CaptureKind, CapturePermissions } from "../../../src/shared/plugins/capture";
import { CaptureDesk, type CaptureDoor, type CaptureView, NOTHING_CAPTURED, captureRefusal } from "../../../src/renderer/src/capture/captureDesk";
import { startFeed } from "../../../src/renderer/src/capture/captureFeed";
import { wasSent } from "../../../src/renderer/src/capture/captureGate";
import { startDrawnFeed } from "../../../src/renderer/src/capture/drawnFeed";
import { captureAnswer, type FrameCaptureSpec, heldMessage } from "../../../src/renderer/src/plugins/frames/frameCapture";
import { Microphone } from "../../../src/renderer/src/voice/microphone";

/**
 * A card's camera and microphone on a phone (docs/live-prototype-security.md, "Camera and microphone"): the desktop's
 * own desk, holds and bridge, in the page that draws this one card. The page opens the devices; native code draws the
 * row, asks the system, and alone hears the person's press, which each `CaptureOrder` but the last three stands for.
 */
export type CaptureOrder =
  | { do: "allow" | "not-now" | "stop" | "microphone" }
  | { do: "pick"; kind: CaptureKind; id: string }
  /** The card is in front with nothing over it, or not. */
  | { do: "front"; front: boolean }
  /** The app is on screen, or not. */
  | { do: "awake"; awake: boolean }
  /** A call with the first mate has the microphone, or let it go. */
  | { do: "call"; on: boolean };

/** What native code draws. Times are in milliseconds. */
export type CaptureSaid = Omit<CaptureView, "on"> & { on: (NonNullable<CaptureView["on"]> & { elapsed: number | null }) | null };

/** The page draws one card, so its desk has one door. */
const CARD = "card";
/** Android's engine makes a card's tracks and holds its sound itself; WebKit does neither. */
export const isChromium = () => "MediaStreamTrackProcessor" in window;
/** How often native code hears how loud the microphone is. */
const LEVEL_MS = 100;

type Host = {
  native: (message: object) => Promise<unknown>;
  tell: (change: { permissions?: CapturePermissions; devicesChanged?: true }) => void;
  /** A capture is on, so sound the body starts plays with no press, or it is over. */
  capturing: (on: boolean) => void;
  /** The body as it was sent, whose own addresses a press may open. */
  body: () => string;
};

export type CardCapture = {
  /** What the bridge's `capture` request is answered from: absent where this drawing offers none. */
  spec: () => FrameCaptureSpec;
  answer: (ask: CaptureAsk, stillThere: () => boolean) => ReturnType<typeof captureAnswer>;
  held: (message: FrameMessage, asked: boolean) => Promise<boolean> | null;
  /** The card is drawn again: `offers` when its code may ask, `used` when an earlier page of it had a capture. */
  drawn: (given: { offers: boolean; used: boolean }) => void;
  /** The body's code loaded its frame again: the document that had the devices is gone. */
  documentGone: () => void;
  order: (order: CaptureOrder) => Promise<void>;
};

export function cardCapture(host: Host): CardCapture {
  const microphone = new Microphone();
  let desk: CaptureDesk | undefined;
  let door: CaptureDoor | undefined;
  let offers = false;
  let used = false;
  let front = false;
  let awake = true;
  let releaseCall: (() => void) | undefined;
  let view: CaptureView = NOTHING_CAPTURED;
  let levels: ReturnType<typeof setInterval> | undefined;
  let running: number | undefined;
  /** Moves with each ask of native code and each ending, so an answer that comes after an ending is known as late. */
  let begins = 0;
  /** Whether the body's document has been in front. */
  let opened = false;
  let early: ((inFront: boolean) => void)[] = [];

  const say = (message: object) => void host.native(message).catch(() => {});
  const changed = (next: CaptureView) => {
    view = next;
    const { on } = next;
    const said: CaptureSaid = { ...next, on: on && { ...on, elapsed: on.since === null ? null : performance.now() - on.since } };
    say({ type: "capture-view", view: said });
    const hears = on?.microphone === true && on.microphoneState === "on";
    if (hears && !levels) levels = setInterval(() => say({ type: "capture-level", level: desk?.level ?? 0 }), LEVEL_MS);
    else if (!hears) { clearInterval(levels); levels = undefined; }
  };

  // Made at the first card that may ask: a page with no address has no devices to join.
  function open(): CaptureDoor | undefined {
    const { mediaDevices } = navigator;
    if (!mediaDevices || door) return door;
    desk = new CaptureDesk({
      media: mediaDevices,
      main: {
        begin: async (kinds) => {
          const asked = ++begins;
          const started = await host.native({ type: "capture-begin", ...kinds }) as CaptureStarted;
          if (!started.ok) return started;
          // The capture ended while the system still asked the person: their yes opens nothing.
          if (asked !== begins) { say({ type: "capture-end", id: started.id }); return { ok: false, why: "locked" }; }
          running = started.id;
          host.capturing(true);
          return started;
        },
        end: () => {
          begins += 1;
          if (running === undefined) return;
          host.capturing(false);
          say({ type: "capture-end", id: running });
          running = undefined;
        },
      },
      microphone,
      feed: isChromium() ? startFeed : startDrawnFeed,
      now: () => performance.now(),
      shown: () => front && awake,
      // Only native code gives an order, and only on a press of its own row, chip or key.
      takePress: () => true,
      startSound: async (started) => { await host.native({ type: "capture-sound", started }); },
      changed,
    });
    door = desk.door(CARD, (permissions) => host.tell({ permissions }));
    door.show(front);
    mediaDevices.addEventListener("devicechange", () => {
      desk?.devicesChanged();
      host.tell({ devicesChanged: true });
    });
    return door;
  }

  /**
   * A phone loads the cards beside the shown one and runs their code, where a desktop card's runs as it opens. So what
   * a document asks before it was ever in front waits until it is, and is refused if the document goes first.
   */
  async function ask(at: CaptureDoor, asked: CaptureAsk): Promise<CaptureAnswer> {
    if (asked.op === "open" && !opened && !(await new Promise<boolean>((come) => early.push(come))))
      return captureRefusal("NotAllowedError");
    return at.ask(asked);
  }
  function answerEarly(inFront: boolean) {
    const waiting = early;
    early = [];
    for (const come of waiting) come(inFront);
  }
  function documentGone() {
    opened = front;
    answerEarly(false);
    door?.documentGone();
  }

  /**
   * A press in the body as native code saw it. The page's own `userActivation` is no proof: WebKit counts each call from
   * native code as one.
   */
  const press = (take: boolean) => host.native({ type: "press", take }).then((pressed) => pressed === true, () => false);
  const holdSends: NonNullable<FrameCaptureSpec["holdSends"]> = (needs, href) => {
    if (!used && !desk?.hasCaptured(CARD)) return null;
    if (needs === "held") return press(false);
    return press(true).then((pressed) => pressed && (needs !== "address" || (href !== undefined && wasSent(host.body(), href))));
  };
  const spec = (): FrameCaptureSpec => {
    const at = offers ? door : undefined;
    return { ...(at ? { capture: { ask: (asked) => ask(at, asked), documentGone } } : {}), holdSends };
  };

  return {
    spec,
    answer: (asked, stillThere) => captureAnswer(spec().capture, asked, stillThere),
    held: (message, asked) => heldMessage({ holdSends }, message, asked),
    drawn: (given) => {
      documentGone();
      offers = given.offers && open() !== undefined;
      used ||= given.used;
    },
    documentGone,
    async order(order) {
      switch (order.do) {
        case "allow": return desk?.allow();
        case "not-now": return desk?.notNow();
        case "stop": return desk?.end();
        case "microphone": return desk?.resumeMicrophone();
        case "pick": return desk?.pick(order.kind, order.id);
        case "front":
          front = order.front;
          door?.show(front);
          if (front) { opened = true; answerEarly(true); }
          return;
        case "awake":
          awake = order.awake;
          if (!awake) desk?.end();
          return;
        case "call":
          if (order.on) releaseCall ??= microphone.claim("call") ?? undefined;
          else { releaseCall?.(); releaseCall = undefined; }
          return;
      }
    },
  };
}
