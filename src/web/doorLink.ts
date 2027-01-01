import { browserFrameKeySchema } from "@shared/browserFrames";
import {
  BROWSER_CHALLENGE_PATH,
  BROWSER_UPGRADE_QUERY,
  type BrowserPageFacts,
  browserChallengeSchema,
  browserProofText,
} from "@shared/browsers";
import { CARDS_DELTA_CHANNEL, HeldCards } from "@shared/cardChanges";
import { ownChannel, SPELLINGS } from "@shared/codeNames";
import {
  CONNECTION_CLOSE,
  CONNECTION_MAX_FRAME_BYTES,
  CONNECTION_PATH,
  type ConnectionCursor,
  FRAME_REFUSAL,
  invokeArgs,
} from "@shared/connection";
import { HOME_TAKES_BY_NAME } from "@shared/homeTakes";
import { type CoreInvokeChannel, invokeContract } from "@shared/ipc";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { VIEW_FLOOR } from "@shared/protocolVersion";
import { VIEW_PUSHES } from "@shared/viewPushes";
import { WINDOW_ASK_LIVE } from "@shared/windowAsks";
import { packInvokeFrames, STAGED_CHANNELS } from "../core/connection/stagedText";
import { type KeptKey, signed } from "./browserKey";
import { PAGE_PUSHES } from "./homePages";

/**
 * The browser's one connection to the first mate (docs/browser-door.md, "The
 * connection"): the view contract a phone speaks, over the WebSocket the
 * browser door admitted by this browser's key. It proves the key afresh on
 * every dial, says its hello, and then carries the window's requests and the
 * first mate's pushes, catching up from its place after a drop.
 */

/** Where the link stands, as the window's view of this computer says it (`ThisMac`'s `contact`). */
export type DoorContact = "reaching" | "in-reach" | "lost";

/** Why the link ends for good: the first mate removed this browser, or no longer holds it at all. */
export type DoorEnding = "removed" | "not-paired";

export type DoorLinkOptions = {
  facts: BrowserPageFacts;
  key: KeptKey;
  /**
   * Each push and live frame the page reads, by its own spelling: `replayed`
   * for a push a welcome sent again because the page missed it.
   */
  onPush: (channel: string, payload: unknown, replayed: boolean) => void;
  onContact: (contact: DoorContact, welcome: DoorWelcome | null) => void;
  /** An answer went ahead of updates still on their way, or the last of those came, as `HomeLinkState.behind` says. */
  onBehind: (behind: boolean) => void;
  /** A welcomed connection closed, before anything dials again or the link ends. */
  onDropped: () => void;
  onEnding: (ending: DoorEnding) => void;
  /** This computer refused it control for now: it stays paired and dials again later. */
  onControlOff: () => void;
  /** The words of a change asked while the connection is down, which is never sent later. */
  notSent: () => string;
  /** Ms before each dial after a drop: the first at once, then longer up to the last. */
  backoff?: readonly number[];
};

/** What the last welcome said that the window shows. */
export type DoorWelcome = {
  name: string | null;
  access: "full" | "read";
  /** The contract version the home speaks, which folds in older changes by name. */
  version: string | null;
  changes: readonly string[];
  catchUp: "replay" | "reload";
  /** The key this browser's frame paths carry (docs/browser-door.md, "Frames"), or null where the home serves none. */
  frameKey: string | null;
};

/** The live frames a window draws, outside the numbered pushes, as a desktop view broadcasts them, and the one the page answers. */
const LIVE_SHOWN = new Set([
  "inf:event",
  "inf:computers:resources",
  "inf:cards:draft",
  "inf:browser:frame",
  "inf:call:live",
  WINDOW_ASK_LIVE,
]);

const BACKOFF = [0, 1_000, 2_000, 5_000, 10_000, 30_000] as const;

/**
 * How long one try waits for its welcome: a network that drops packets
 * answers nothing, and without a limit the link would wait on it for minutes.
 */
const DIAL_LIMIT_MS = 20_000;

type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/** One frame's parts joined back, as `FramePartsReader` does on a computer (src/core/connection/frameParts.ts). */
class PartsReader {
  private owed = 0;
  private have = 0;
  private parts: string[] = [];
  private readonly encoder = new TextEncoder();

  read(text: string): string | undefined {
    if (this.owed === 0) {
      if (text.length <= 64 && text.startsWith('{"t":"parts"')) {
        const said = JSON.parse(text) as { bytes?: unknown };
        if (
          typeof said.bytes !== "number" ||
          !Number.isInteger(said.bytes) ||
          said.bytes < 1 ||
          said.bytes > CONNECTION_MAX_FRAME_BYTES
        )
          throw new Error("A frame's parts named no length.");
        this.owed = said.bytes;
        return undefined;
      }
      return text;
    }
    // A call's frame or a click's answer, which the home writes between the parts, starts with a line feed, as no part does.
    if (text.startsWith("\n")) return text;
    this.parts.push(text);
    this.have += this.encoder.encode(text).length;
    if (this.have < this.owed) return undefined;
    const over = this.have > this.owed;
    const frame = this.parts.join("");
    this.owed = 0;
    this.have = 0;
    this.parts = [];
    if (over) throw new Error("A frame's parts ran past the length their header named.");
    return frame;
  }
}

export class DoorLink {
  private socket: WebSocket | null = null;
  private welcomed = false;
  /** Whether any welcome came yet: until then the page is still opening, and what it asks waits. */
  private everWelcomed = false;
  private cursor: ConnectionCursor | null = null;
  /** The newest push the latest welcome numbered: one at or before it is a replay. */
  private welcomedAt = 0;
  /** The card list this connection's pushes add up to. */
  private heldCards = new HeldCards();
  /** The newest push an answer went ahead of, and whether the page still waits for it. */
  private passed = 0;
  private behind = false;
  private takesParts = false;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  /** Requests asked before the welcome, sent once it comes. */
  private queued: Array<() => void> = [];
  private tries = 0;
  private ended = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the dial under way; a new dial, a welcome and a drop each let it go. */
  private dialing: AbortController | null = null;

  constructor(private readonly options: DoorLinkOptions) {}

  start(): void {
    void this.dial();
  }

  /** Dials at once rather than at the next wait, letting go a connection or a dial that no longer answers. */
  tryNow(): void {
    if (this.ended) return;
    this.tries = 0;
    clearTimeout(this.timer);
    this.dialing?.abort();
    if (this.socket) this.abandon(this.socket);
    else void this.dial();
  }

  /**
   * What the window asks. While the connection is down a read waits for the
   * next welcome and a change is refused at once, as `HomeLink.invoke` does,
   * so no press lands after the person moved on.
   */
  ask(channel: string, args: unknown[]): Promise<unknown> {
    const change = invokeContract[channel as CoreInvokeChannel]?.effect === "change";
    if (change && this.everWelcomed && !this.connected())
      return Promise.reject(new Error(this.options.notSent()));
    return this.invoke(channel, args);
  }

  private connected(): boolean {
    return this.welcomed && this.socket?.readyState === WebSocket.OPEN;
  }

  /**
   * A core request, sent to the first mate once welcomed: what `ask` lets
   * through, and what the page says for itself, never at a press: its browser
   * watches, frames and notifications, a call's end, whether someone is here
   * and an ask it answered.
   */
  invoke(channel: string, args: unknown[]): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error("This browser is no longer paired."));
    return new Promise((resolve, reject) => {
      const send = () => {
        const id = this.nextId++;
        const parts = this.takesParts && STAGED_CHANNELS.has(channel);
        const packed = packInvokeFrames(id, channel, invokeArgs(args), parts);
        if (!packed) return reject(new Error(FRAME_REFUSAL));
        this.waiting.set(id, { resolve, reject });
        for (const frame of packed.frames) this.socket?.send(frame);
      };
      if (this.connected()) send();
      else this.queued.push(send);
    });
  }

  /** Asks the first mate to take this browser off its list (Settings → Controlling → Leave). */
  leave(): void {
    if (this.welcomed) this.socket?.send(JSON.stringify({ t: "leave" }));
  }

  private async dial(): Promise<void> {
    if (this.ended) return;
    const dialing = new AbortController();
    this.dialing = dialing;
    this.options.onContact("reaching", null);
    const { facts, key } = this.options;
    this.timer = setTimeout(() => {
      dialing.abort();
      if (this.socket) this.abandon(this.socket);
      else this.again();
    }, DIAL_LIMIT_MS);
    let nonce: string;
    try {
      const named = new URLSearchParams({ [BROWSER_UPGRADE_QUERY.browser]: key.browserId });
      const answer = await fetch(`${BROWSER_CHALLENGE_PATH}?${named}`, {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        signal: dialing.signal,
      });
      if (dialing.signal.aborted) return;
      if (answer.status === 404) {
        // Chromium leaves a request open until its answer's body is read, a cancelled body's too.
        void answer.text().catch(() => undefined);
        return this.end("not-paired");
      }
      nonce = browserChallengeSchema.parse(await answer.json()).nonce;
    } catch {
      // Whatever ended this dial already set the next one.
      return dialing.signal.aborted ? undefined : this.again();
    }
    const proof = await signed(key.keys, browserProofText(facts.origin, nonce));
    if (dialing.signal.aborted) return;
    const query = new URLSearchParams({
      [BROWSER_UPGRADE_QUERY.browser]: key.browserId,
      [BROWSER_UPGRADE_QUERY.nonce]: nonce,
      [BROWSER_UPGRADE_QUERY.proof]: proof,
    });
    const socket = new WebSocket(
      `${facts.origin.replace(/^http/, "ws")}${CONNECTION_PATH}?${query}`,
    );
    this.socket = socket;
    const parts = new PartsReader();
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          t: "hello",
          protocolVersion: facts.protocolVersion,
          appVersion: facts.appVersion,
          as: "view",
          viewFloor: VIEW_FLOOR,
          ...(this.cursor ? { cursor: this.cursor } : {}),
          spellings: [...SPELLINGS],
          ...(facts.changes ? { changes: facts.changes } : {}),
          ...(facts.laterChanges ? { laterChanges: facts.laterChanges } : {}),
        }),
      );
    };
    socket.onmessage = (message) => {
      if (this.socket !== socket || typeof message.data !== "string") return;
      let text: string | undefined;
      try {
        text = parts.read(message.data);
      } catch {
        this.abandon(socket);
        return;
      }
      if (text !== undefined) this.heard(text);
    };
    socket.onclose = (closed) => this.dropped(socket, closed.code);
  }

  /**
   * Closes a connection that lost something, and dials again at once.
   * `close()` still hands on what the browser already received and may wait
   * on the other end, so the socket is let go here and nothing more is read
   * from it.
   */
  private abandon(socket: WebSocket): void {
    socket.close();
    this.dropped(socket);
  }

  private dropped(socket: WebSocket, code?: number): void {
    if (this.socket !== socket) return;
    this.socket = null;
    const was = this.welcomed;
    this.welcomed = false;
    for (const waiting of this.waiting.values()) {
      const lost = new Error("The connection to the first mate's computer went mid-request.");
      lost.name = LOST_ANSWER;
      waiting.reject(lost);
    }
    this.waiting.clear();
    if (was) this.options.onDropped();
    if (code === CONNECTION_CLOSE.unpaired) {
      this.end("removed");
      return;
    }
    if (code === CONNECTION_CLOSE.controlOff) {
      // Still paired, with its key: this computer has not let it control the
      // first mate yet, so it asks again only at the slowest wait.
      this.options.onControlOff();
      this.tries = (this.options.backoff ?? BACKOFF).length - 1;
    } else if (was) this.tries = 0;
    this.again();
  }

  /**
   * Whether a push skips a number after this page's place, so one was lost on
   * the way (docs/connection.md, "Catching up"), as `HomeLink.skipped` reads
   * it. A replay that itself skipped one would skip it again, so the place
   * goes and the next welcome has the page read everything.
   */
  private skipped(seq: number): boolean {
    if (!this.cursor || seq <= this.cursor.seq + 1) return false;
    if (seq <= this.welcomedAt) this.cursor = null;
    return true;
  }

  private notePassed(): void {
    const behind = this.cursor !== null && this.passed > this.cursor.seq;
    if (behind === this.behind) return;
    this.behind = behind;
    this.options.onBehind(behind);
  }

  private again(): void {
    if (this.ended) return;
    this.options.onContact(this.tries === 0 ? "reaching" : "lost", null);
    const backoff = this.options.backoff ?? BACKOFF;
    const wait = backoff[Math.min(this.tries, backoff.length - 1)] ?? 0;
    this.tries++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.dial(), wait);
  }

  private end(ending: DoorEnding): void {
    this.ended = true;
    clearTimeout(this.timer);
    for (const waiting of this.waiting.values())
      waiting.reject(new Error("This browser is no longer paired."));
    this.waiting.clear();
    this.queued = [];
    this.options.onEnding(ending);
  }

  private heard(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (frame.t) {
      case "welcome": {
        clearTimeout(this.timer);
        this.welcomed = true;
        this.everWelcomed = true;
        const epoch = String(frame.epoch);
        this.welcomedAt = Number(frame.seq);
        this.heldCards = new HeldCards();
        // A replay goes on from this page's place, which moves with each replayed push, so a drop
        // partway through replays the rest (docs/connection.md, "Catching up").
        if (frame.catchUp !== "replay" || this.cursor?.epoch !== epoch) {
          this.cursor = { epoch, seq: this.welcomedAt };
          this.passed = 0;
        }
        this.notePassed();
        const changes = [
          ...((frame.changes as string[] | undefined) ?? []),
          ...((frame.laterChanges as string[] | undefined) ?? []),
        ];
        this.takesParts = changes.includes(HOME_TAKES_BY_NAME.pictureSets);
        this.options.onContact("in-reach", {
          name: typeof frame.name === "string" ? frame.name : null,
          access: frame.access === "full" ? "full" : "read",
          version: typeof frame.protocolVersion === "string" ? frame.protocolVersion : null,
          changes,
          catchUp: frame.catchUp === "replay" ? "replay" : "reload",
          frameKey: browserFrameKeySchema.safeParse(frame.frameKey).data ?? null,
        });
        const queued = this.queued;
        this.queued = [];
        for (const send of queued) send();
        return;
      }
      case "push": {
        if (this.socket && typeof frame.seq === "number" && this.skipped(frame.seq)) {
          this.abandon(this.socket);
          return;
        }
        let channel = ownChannel(String(frame.channel));
        let payload = frame.payload;
        if (channel === "inf:cards") this.heldCards.whole(Number(frame.seq), payload);
        else if (channel === CARDS_DELTA_CHANNEL) {
          channel = "inf:cards";
          payload = this.heldCards.changed(Number(frame.seq), payload);
          if (payload === null) {
            // The place stays before it, so the replay brings the list whole.
            if (this.socket) this.abandon(this.socket);
            return;
          }
        }
        if (this.cursor && typeof frame.seq === "number")
          this.cursor = { ...this.cursor, seq: frame.seq };
        const replayed = typeof frame.seq === "number" && frame.seq <= this.welcomedAt;
        if (VIEW_PUSHES.has(channel as never) || PAGE_PUSHES.has(channel as never))
          this.options.onPush(channel, payload, replayed);
        // A whole list a later one replaced: what an answer went ahead of comes in that one.
        if (typeof frame.by === "number" && Number(frame.seq) <= this.passed)
          this.passed = Math.max(this.passed, frame.by);
        this.notePassed();
        return;
      }
      case "live": {
        const channel = ownChannel(String(frame.channel));
        if (LIVE_SHOWN.has(channel)) this.options.onPush(channel, frame.payload, false);
        return;
      }
      case "result": {
        const id = Number(frame.id);
        const waiting = this.waiting.get(id);
        if (!waiting) return;
        this.waiting.delete(id);
        if (frame.ok === true) {
          // Said before the answer, as `HomeLink` does, so the window shows the change with it.
          if (frame.unconfirmed === true) this.options.onPush("inf:save:unconfirmed", {}, false);
          if (typeof frame.after === "number") {
            this.passed = Math.max(this.passed, frame.after);
            this.notePassed();
          }
          waiting.resolve(frame.value);
        } else waiting.reject(new Error(String(frame.error ?? "The first mate refused it.")));
        return;
      }
      // The last frame of a removed browser: the page closes and dials no more.
      case "unpaired":
        this.socket?.close();
        this.end("removed");
        return;
      case "control-off":
        return;
      default:
        return;
    }
  }
}
