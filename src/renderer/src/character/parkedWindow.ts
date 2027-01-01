/**
 * Whether no display shows more of the window than a thin strip, as the main
 * process reads it (src/main/parkedWindow.ts). Until the first reading, the
 * window stands where it can be seen.
 */
let parked = false;
const listeners = new Set<() => void>();

function setWindowParked(next: boolean): void {
  if (parked === next) return;
  parked = next;
  for (const listener of listeners) listener();
}

export function windowParked(): boolean {
  return parked;
}

/** Hears each change; returns the unsubscribe. */
export function onWindowParkedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads it once and follows each change after; call once. */
export function followWindowParked(): void {
  const api = window.infinitary.app;
  let pushed = false;
  api.onWindowParked((now) => {
    pushed = true;
    setWindowParked(now.parked);
  });
  void api.windowParked().then(
    (now) => {
      // A push that arrived first is newer than this answer.
      if (!pushed) setWindowParked(now.parked);
    },
    () => undefined,
  );
}
