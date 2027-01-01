import type { InvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { FakeBridge } from "./bridge";
import { held } from "./devicesTab";

/**
 * Every reading the window asks on one channel, held until the test answers
 * it, as a slow connection to the first mate's computer holds it: a menu that
 * waits for the reading shows nothing of it meanwhile.
 */
export function slowReads<C extends InvokeChannel>(bridge: FakeBridge, channel: C) {
  const asked: ReturnType<typeof held<InvokeResponse<C>>>[] = [];
  bridge.answer(channel, () => {
    const reading = held<InvokeResponse<C>>();
    asked.push(reading);
    return reading.promise;
  });
  const newest = () => {
    const reading = asked.at(-1);
    if (!reading) throw new Error(`The window asked nothing on ${channel}`);
    return reading;
  };
  return {
    /** What the newest reading asked for. */
    request: () => bridge.requests(channel).at(-1) as InvokeRequest<C> | undefined,
    count: () => asked.length,
    answer: (value: InvokeResponse<C>) => newest().resolve(value),
    fail: (reason: string) => newest().reject(new Error(reason)),
  };
}

/** Two frames, in which an answer that arrived is drawn. */
export const drawnAgain = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
