import type { InvokeChannel } from "@shared/ipc";
import { ReadRound, windowReads } from "./oneTime";

/**
 * Follows one value the first mate's computer holds and pushes whole: read
 * now, on every push, and each time the link comes back, since a change
 * missed while it was down is never pushed again (docs/view.md, "A drop").
 * An answer can land after a push, or after the answer to a later ask
 * (docs/connection.md, "Pacing and liveness"), so nothing older than what was
 * last heard is told. A read that fails leaves what was last heard; `unread`
 * runs only while nothing was.
 */
export function followNewest<T>(
  from: {
    channel: InvokeChannel;
    read: () => Promise<T>;
    onPush: (heard: (value: T) => void) => () => void;
  },
  heard: (value: T) => void,
  unread: () => void = () => {},
): () => void {
  let live = true;
  let moments = 0;
  // The moment of the push, or of the ask, that brought what was last heard; 0 before any.
  let newest = 0;
  const hear = (value: T, moment: number) => {
    if (!live || moment < newest) return;
    newest = moment;
    heard(value);
  };
  const read = (round = new ReadRound()): Promise<void> => {
    const asked = ++moments;
    return round.ask(from.channel, [], from.read).then(
      (value) => hear(value, asked),
      () => {
        if (live && newest === 0) unread();
      },
    );
  };
  const offPushes = from.onPush((value) => hear(value, ++moments));
  const offReturns = windowReads.follow(read);
  void read();
  return () => {
    live = false;
    offPushes();
    offReturns();
  };
}
