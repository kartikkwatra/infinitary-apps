import {
  type CallEnd,
  type CallLive,
  type CallStarted,
  callLiveSchema,
  callNowSchema,
  callStartedSchema,
} from "@shared/liveVoice";

/**
 * Whether a call with the first mate is on in a window of this program
 * (docs/live-voice.md, "Audio"), read from the call's own state pushes as
 * they pass on their way to the window: the microphone is allowed while one
 * is on, as it is while dictation is on.
 */
class CallsHere {
  private readonly on = new Set<string>();

  heard(payload: unknown): void {
    const live = callLiveSchema.safeParse(payload);
    if (!live.success || live.data.kind !== "state") return;
    if (live.data.state === "ended") this.on.delete(live.data.callId);
    else this.on.add(live.data.callId);
  }

  get live(): boolean {
    return this.on.size > 0;
  }
}

export const callsHere = new CallsHere();

/** A window of this program, gone once it closes, loads another page or its page dies. */
export type CallWindow = { onGone(listener: () => void): void };

/** A call a window started over the connection; `callId` is null until the first mate names it. */
type Held = { callId: string | null; gone: boolean };

/**
 * The calls one connection to the first mate carries. The first mate hears
 * the connection as the call's listener, and the connection outlives the
 * window that holds the call's microphone and speaker, so the first mate's
 * own end for a listener that goes never comes when only that window goes:
 * this side asks for it (`start`). When the connection itself goes, the
 * first mate ends its calls, but its word of that end has no connection left
 * to come by, so this side ends them in the window: it stops listening and
 * the microphone is no longer allowed for it.
 */
export class CallsOverLink {
  private readonly on = new Set<string>();
  private readonly held = new Set<Held>();
  /** Every call `heardNow` heard end on this connection, and why. */
  private readonly over = new Map<string, CallEnd>();

  constructor(
    private readonly toWindow: (live: CallLive) => void,
    /** Asks the first mate over the connection to end this call. */
    private readonly hangUp: (callId: string) => Promise<unknown>,
  ) {}

  /**
   * A window's call start, asked over the connection by `ask`. Once the
   * window goes, the first mate is asked to end the call: at once when it has
   * its name, else as soon as it gets one.
   */
  async start(ask: () => Promise<unknown>, window: CallWindow | undefined): Promise<unknown> {
    const held: Held = { callId: null, gone: false };
    this.held.add(held);
    window?.onGone(() => {
      held.gone = true;
      this.letGo(held);
    });
    let answer: unknown;
    try {
      answer = await ask();
    } catch (error) {
      this.held.delete(held);
      throw error;
    }
    const started: CallStarted | undefined = callStartedSchema.safeParse(answer).data;
    if (!started?.started) this.held.delete(held);
    // A call that ended before its answer came is no longer held.
    else if (this.held.has(held)) {
      held.callId ??= started.callId;
      this.letGo(held);
    }
    return answer;
  }

  /** A push for a call, on its way to the window that started it. */
  heard(payload: unknown): void {
    const live = callLiveSchema.safeParse(payload).data;
    if (!live) return;
    const { callId } = live;
    const over = this.over.get(callId);
    const naming = live.kind === "state" && live.state === "connecting";
    // Of a call whose end came first, the window hears its name, then that end, and nothing else.
    if (over !== undefined && !naming) return;
    if (live.kind === "state") {
      if (live.state === "ended") this.ended(callId);
      else this.on.add(callId);
      if (naming) this.named(callId);
    }
    this.say(live);
    if (over !== undefined) this.end(callId, over);
  }

  /**
   * What the first mate tells every device about the call that is on. It
   * names the last call that ended, so an end asked on another device closes
   * the microphone here even when the call's own word of it comes late or
   * never. Another call being on ends nothing here: only a call's own id does.
   */
  heardNow(payload: unknown): void {
    const ended = callNowSchema.safeParse(payload).data?.ended;
    if (!ended) return;
    this.over.set(ended.callId, ended.reason);
    if (this.on.has(ended.callId)) this.end(ended.callId, ended.reason);
  }

  /** The connection closed: every call it carried ended with it. */
  dropped(): void {
    const ended = [...this.on];
    this.on.clear();
    this.over.clear();
    for (const held of this.held) if (held.callId !== null) this.held.delete(held);
    for (const callId of ended)
      this.say({ kind: "state", callId, state: "ended", ended: "listener-gone" });
  }

  /**
   * A call the first mate started connecting is the call of the one start
   * here still waiting for its answer. With two waiting, only their answers
   * say whose it is: the first mate holds one call at a time and refuses the
   * other.
   */
  private named(callId: string): void {
    const held = [...this.held];
    if (held.some((one) => one.callId === callId)) return;
    const waiting = held.filter((one) => one.callId === null);
    const [only] = waiting;
    if (!only || waiting.length > 1) return;
    only.callId = callId;
    this.letGo(only);
  }

  /** Ends a gone window's call at the first mate, once it has a name. */
  private letGo(held: Held): void {
    if (!held.gone || held.callId === null) return;
    this.held.delete(held);
    // An end the connection could not carry needs no other: the first mate
    // ends every call of a connection that closes.
    void this.hangUp(held.callId).catch(() => {});
  }

  private ended(callId: string): void {
    this.on.delete(callId);
    for (const held of this.held) if (held.callId === callId) this.held.delete(held);
  }

  private end(callId: string, reason: CallEnd): void {
    this.ended(callId);
    this.say({ kind: "state", callId, state: "ended", ended: reason });
  }

  private say(live: CallLive): void {
    callsHere.heard(live);
    this.toWindow(live);
  }
}
