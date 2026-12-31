/** Whether what asks can be seen, and each time that may have changed. */
export type Seen = {
  now: () => boolean;
  /** Returns the unsubscribe. */
  onChange: (listener: () => void) => () => void;
};

/**
 * Calls `ask` every `ms` while `seen`, not at all while unseen, and at once
 * each time it is seen again. The first ask, before any `ms` has passed, is
 * the caller's own. Returns what ends it.
 */
export function renewWhileSeen(seen: Seen, ask: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const follow = () => {
    if (!seen.now()) {
      clearInterval(timer);
      timer = undefined;
      return false;
    }
    if (timer !== undefined) return false;
    timer = setInterval(ask, ms);
    return true;
  };
  follow();
  const unbind = seen.onChange(() => {
    if (follow()) ask();
  });
  return () => {
    unbind();
    clearInterval(timer);
  };
}
