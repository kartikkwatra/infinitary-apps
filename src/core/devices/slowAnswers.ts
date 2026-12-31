import { CARDS_DELTA_CHANNEL } from "@shared/cardChanges";
import { ownChannel } from "@shared/codeNames";
import { REPLACED_PUSH_CHANNEL } from "@shared/connection";
import { invokeContract, PUSH_CHANNELS } from "@shared/ipc";
import type { HeardMessage } from "../connection/frameParts";

/**
 * The answers a window waited long for (docs/freeze-recorder.md, "A window's
 * own waits"). Every name in a line is one of the app's own fixed names,
 * never what the home or a page sent, so no line can hold a card's words, a
 * message, a path or an address.
 */

/** A wait longer than this leaves a line, whether for an answer, the page or the main process. */
export const SLOW_WAIT_MS = 2_000;
/** How often the line of a wait still going on is written again, so an app forced to quit leaves its length near. */
export const WAIT_AGAIN_MS = 10_000;

const FRAME_KINDS = [
  "welcome",
  "push",
  "live",
  "result",
  "invoke",
  "unpaired",
  "control-off",
] as const;
type FrameKind = (typeof FRAME_KINDS)[number] | "other";

/** A frame that arrived during a wait: for a result, the channel of the ask it answers. */
type FrameLine = { kind: FrameKind; channel?: string; bytes: number; own?: true };

export type AnswerLine = {
  wait: "answer";
  channel: string;
  at: string;
  ms: number;
  /** What arrived from the home meanwhile. */
  bytes: number;
  /** The frame most of those bytes were of, with its whole size; `own` when it was the answer itself. */
  frame?: FrameLine;
  ended?: "answered" | "refused" | "lost";
};

export type StallLine = {
  wait: "main" | "page";
  at: string;
  ms: number;
  ended?: "answered" | "gone";
};

/** A wait's one line, written whole each time it is called: with no `ended` while the wait goes on. */
export type WriteWait = (line: AnswerLine | StallLine) => void;

export type AnswerWait = {
  /** The same ask went again under another request id. */
  sentAs: (id: number) => void;
  ended: (how: NonNullable<AnswerLine["ended"]>) => void;
};

type Frame = { kind: FrameKind; channel?: string; bytes: number; answers?: number };
type Ask = {
  readonly channel: string;
  readonly at: string;
  since: number;
  id: number;
  bytes: number;
  /** The frame whose parts are arriving, and what of it came since the ask. */
  arriving?: Frame;
  arrived: number;
  /** The frame most came of since the ask. */
  most?: Frame;
  mostBytes: number;
  write?: WriteWait;
  writtenAt: number;
};

const FRAME_NAMES: ReadonlySet<string> = new Set([
  ...PUSH_CHANNELS,
  CARDS_DELTA_CHANNEL,
  REPLACED_PUSH_CHANNEL,
]);

/** Longer than any frame's opening, up to its channel or request id. */
const OPENING_BYTES = 160;
/** Anchored at the frame's start, since a payload may hold the same keys. */
const KIND = /^\s*\{"t":"([a-z-]+)"/;
const CHANNEL = /^\s*\{"t":"(?:push|live)",(?:"seq":\d+,)?"channel":"([^"\\]+)"/;
const RESULT_ID = /^\s*\{"t":"result","id":(\d+)/;

export class SlowAnswers {
  private readonly asks = new Set<Ask>();
  /** The frame whose parts are arriving on this connection. */
  private arriving: Frame | undefined;

  constructor(
    private readonly options: {
      now: () => number;
      /** Notes that the main process runs, before a wait is measured. */
      beat: () => void;
      /** Whether the window shows this link's first mate: nobody waits on another's answers. */
      shown: () => boolean;
      open: () => WriteWait;
    },
  ) {}

  /** A new connection: what was arriving on the last one never ends. */
  connected(): void {
    this.arriving = undefined;
  }

  asked(channel: string, id: number): AnswerWait | undefined {
    if (!this.options.shown()) return undefined;
    const ask: Ask = {
      channel: Object.hasOwn(invokeContract, channel) ? channel : "other",
      at: new Date().toISOString(),
      since: this.options.now(),
      id,
      bytes: 0,
      arrived: 0,
      mostBytes: 0,
      writtenAt: 0,
    };
    this.asks.add(ask);
    return {
      sentAs: (next) => {
        ask.id = next;
      },
      ended: (how) => {
        if (!this.asks.has(ask)) return;
        this.options.beat();
        this.asks.delete(ask);
        const now = this.options.now();
        if (ask.write || now - ask.since > SLOW_WAIT_MS) this.write(ask, now, how);
      },
    };
  }

  heard(message: Buffer, of: HeardMessage): void {
    let frame: Frame;
    if (of.part === "whole") frame = this.read(message, of.frameBytes);
    else {
      if (of.part === "first" || !this.arriving) this.arriving = this.read(message, of.frameBytes);
      frame = this.arriving;
    }
    for (const ask of this.asks) {
      ask.bytes += message.length;
      let came = message.length;
      if (of.part !== "whole") {
        if (ask.arriving !== frame) {
          ask.arriving = frame;
          ask.arrived = 0;
        }
        ask.arrived += message.length;
        came = ask.arrived;
      }
      if (came <= ask.mostBytes) continue;
      ask.most = frame;
      ask.mostBytes = came;
    }
  }

  /** The main process was held from `from` to `to`, so it heard no answer that came meanwhile. */
  mainHeld(from: number, to: number): void {
    for (const ask of this.asks) ask.since += to - Math.max(from, ask.since);
  }

  /** Writes the line of each wait that has just grown long, and again of one that goes on. */
  tick(): void {
    const now = this.options.now();
    for (const ask of this.asks) {
      if (now - ask.since <= SLOW_WAIT_MS) continue;
      if (!ask.write || now - ask.writtenAt >= WAIT_AGAIN_MS) this.write(ask, now);
    }
  }

  private read(message: Buffer, bytes: number): Frame {
    const opening = message.toString("latin1", 0, OPENING_BYTES);
    const said = KIND.exec(opening)?.[1];
    const kind = FRAME_KINDS.find((each) => each === said) ?? "other";
    if (kind === "result") {
      const answers = Number(RESULT_ID.exec(opening)?.[1]);
      const asked = [...this.asks].find((ask) => ask.id === answers);
      return { kind, bytes, answers, ...(asked ? { channel: asked.channel } : {}) };
    }
    const channel = ownChannel(CHANNEL.exec(opening)?.[1] ?? "");
    return { kind, bytes, ...(FRAME_NAMES.has(channel) ? { channel } : {}) };
  }

  private write(ask: Ask, now: number, ended?: AnswerLine["ended"]): void {
    ask.write ??= this.options.open();
    ask.writtenAt = now;
    const { most } = ask;
    ask.write({
      wait: "answer",
      channel: ask.channel,
      at: ask.at,
      ms: Math.round(now - ask.since),
      bytes: ask.bytes,
      ...(most
        ? {
            frame: {
              kind: most.kind,
              ...(most.channel ? { channel: most.channel } : {}),
              bytes: most.bytes,
              ...(most.answers === ask.id ? { own: true as const } : {}),
            },
          }
        : {}),
      ...(ended ? { ended } : {}),
    });
  }
}
