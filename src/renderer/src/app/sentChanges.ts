import type { ChangeEvent, ChangeOutcome } from "@shared/changePresses";
import type { ThisMac } from "@shared/devices";
import { changesOff, changesOffWords, isView, linkCameBack } from "../devices/viewWords";

/**
 * What every sender of a change may ask of it, whichever ledger draws it
 * (primitives/predicted-changes.md): whether its answer was lost, which the
 * error it catches no longer says (src/preload/readableRequest.ts), and how
 * the link it leaves on stands. The store feeds both, from the change door
 * and from this window's own state.
 */
export type SentRequest = {
  /** The change door's number, once one left. */
  id?: number;
  outcome?: ChangeOutcome;
};

const waiting = new Map<number, SentRequest>();
/** The request leaving right now, for the sender whose call it answers. */
let leaving: SentRequest | null = null;

/** Sends, and keeps hold of the first change that leaves within `send`'s own call. */
export function sendWatched<T>(send: () => Promise<T>): {
  answered: Promise<T>;
  request: SentRequest;
} {
  const outer = leaving;
  const request: SentRequest = {};
  leaving = request;
  try {
    return { answered: send(), request };
  } finally {
    leaving = outer;
  }
}

export function noteChange(event: ChangeEvent): void {
  if (event.phase === "sent") {
    if (!leaving || leaving.id !== undefined) return;
    leaving.id = event.id;
    waiting.set(event.id, leaving);
    return;
  }
  const request = waiting.get(event.id);
  if (request) request.outcome = event.outcome;
  waiting.delete(event.id);
}

export type LinkNow = {
  /** Why no change can be made right now, in words, or null while one can. */
  off: string | null;
  /** The times the link went or came back: a press from before one of them is not sent after it. */
  drops: number;
  /** An answer went ahead of updates still on their way here, which may show what it answered. */
  behind: boolean;
};

let link: LinkNow = { off: null, drops: 0, behind: false };
const whenBack = new Set<() => void>();

export const linkNow = (): LinkNow => link;

/** Runs `again` each time the link is back, until the returned function is called. */
export function onLinkBack(again: () => void): () => void {
  whenBack.add(again);
  return () => {
    whenBack.delete(again);
  };
}

export function noteLink(before: ThisMac | null, now: ThisMac): void {
  const off = isView(now) && changesOff(now) ? changesOffWords(now) : null;
  const back = linkCameBack(before, now);
  // The window's own first reading is no drop: `linkCameBack` counts a view's first contact as one.
  const dropped = before !== null && (back || (off !== null && link.off === null));
  link = {
    off,
    drops: link.drops + (dropped ? 1 : 0),
    behind: isView(now) && now.behind === true,
  };
  if (back) for (const again of [...whenBack]) again();
}
