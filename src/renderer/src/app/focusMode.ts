import { useSyncExternalStore } from "react";

/**
 * Focus mode as this window reads it (docs/project-focus.md, "Focus mode").
 * The first mate's computer keeps the switch, so every window follows the
 * same one; this is its copy here.
 */

export type FocusModeState = {
  on: boolean;
  /** Why the last press did not save, in words; null once one does. */
  error: string | null;
};

let state: FocusModeState = { on: false, error: null };
let started = false;
let heard = false;
const listeners = new Set<() => void>();

function set(next: FocusModeState): void {
  if (next.on === state.on && next.error === state.error) return;
  state = next;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  window.infinitary.settings.onFocusMode((on) => {
    heard = true;
    set({ on, error: null });
  });
  void window.infinitary.settings.getFocusMode().then(
    (on) => {
      // A push is never older than this read.
      if (!heard) set({ on, error: null });
    },
    // A first mate that cannot answer holds nothing; the switch says why when pressed.
    () => {},
  );
}

export const focusMode = {
  subscribe(listener: () => void): () => void {
    start();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  state(): FocusModeState {
    return state;
  },
  isOn(): boolean {
    return state.on;
  },
  turn(on: boolean): void {
    void window.infinitary.settings.setFocusMode(on).then(
      (saved) => set({ on: saved, error: null }),
      (error: unknown) =>
        set({ on: state.on, error: error instanceof Error ? error.message : String(error) }),
    );
  },
  toggle(): void {
    focusMode.turn(!state.on);
  },
};

export function useFocusMode(): FocusModeState {
  return useSyncExternalStore(focusMode.subscribe, focusMode.state, focusMode.state);
}
