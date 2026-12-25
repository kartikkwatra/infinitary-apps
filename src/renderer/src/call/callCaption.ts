import { joinHeard } from "@shared/liveVoice";

/**
 * The words of a call as the lines above the message box show them
 * (docs/live-voice.md, "The words"): what the captain was heard to say and
 * what the first mate says back, until a recorded round takes their place.
 * Kept in the window's memory alone, one exchange at a time.
 */
export type CallCaption = {
  /** A new exchange is a new key, so it enters as a new round. */
  key: number;
  /** The captain's words; empty while only the first mate has spoken. */
  you: string;
  mate: string;
};

export type Captions = {
  shown: CallCaption | null;
  key: number;
  /**
   * A spoken request became a round and nothing has been said back since.
   * The provider writes the captain's words out on its own time, often after
   * the request they became, so words heard now are that round's own.
   */
  roundUnanswered: boolean;
  /** A recorded round stands in the caption's place, and its reply line holds what comes back. */
  roundShown: boolean;
};

export const NO_CAPTIONS: Captions = {
  shown: null,
  key: 0,
  roundUnanswered: false,
  roundShown: false,
};

export type CaptionEvent =
  | { kind: "heard"; text: string }
  | { kind: "said"; text: string }
  /** A message opened a round in the conversation: spoken on the call, or typed beside it. */
  | { kind: "round"; spoken: boolean }
  /** No request is left working. */
  | { kind: "answered" };

export function captioned(now: Captions, event: CaptionEvent): Captions {
  switch (event.kind) {
    case "round":
      return { ...now, shown: null, roundUnanswered: event.spoken, roundShown: true };
    case "answered":
      return now.roundUnanswered ? { ...now, roundUnanswered: false } : now;
    case "heard": {
      if (now.roundUnanswered) return now;
      if (now.shown && !now.shown.mate)
        return { ...now, shown: { ...now.shown, you: joinHeard(now.shown.you, event.text) } };
      const key = now.key + 1;
      return {
        shown: { key, you: event.text.trimStart(), mate: "" },
        key,
        roundUnanswered: false,
        roundShown: false,
      };
    }
    case "said": {
      if (now.roundShown) return now.roundUnanswered ? { ...now, roundUnanswered: false } : now;
      if (now.shown) return { ...now, shown: { ...now.shown, mate: now.shown.mate + event.text } };
      const key = now.key + 1;
      return { ...now, key, shown: { key, you: "", mate: event.text } };
    }
  }
}
