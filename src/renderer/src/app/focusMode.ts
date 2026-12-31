import { useSyncExternalStore } from "react";
import { ReadRound, windowReads } from "../plugins/reads/oneTime";
import { SettingSave } from "../settings/settingSave";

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
const listeners = new Set<() => void>();

// Every press shows at once and goes back when it was not made
// (primitives/predicted-changes.md, "Classing a change").
const saved = new SettingSave<boolean>(
  () => window.infinitary.settings.getFocusMode(),
  ({ value, error }) => {
    const next = { on: value ?? false, error };
    if (next.on === state.on && next.error === state.error) return;
    state = next;
    for (const listener of listeners) listener();
  },
);

function start(): void {
  if (started) return;
  started = true;
  // Numbered by push or ask, so a late answer never replaces anything newer.
  let moments = 0;
  let newest = 0;
  const hear = (on: boolean, moment: number) => {
    if (moment < newest) return;
    newest = moment;
    saved.apply(on);
  };
  window.infinitary.settings.onFocusMode((on) => hear(on, ++moments));
  // Asked again each time the link comes back: the first ask may have been
  // lost, and a change missed while it was down is never pushed again
  // (docs/view.md, "A drop").
  const read = (round = new ReadRound()): Promise<void> => {
    const asked = ++moments;
    return round
      .ask("inf:settings:focus-mode:get", [], () => window.infinitary.settings.getFocusMode())
      .then(
        (on) => hear(on, asked),
        // A first mate that cannot answer holds nothing; the switch says why when pressed.
        () => {},
      );
  };
  windowReads.follow(read);
  void read();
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
    void saved.save(
      () => window.infinitary.settings.setFocusMode(on),
      () => on,
    );
  },
  toggle(): void {
    focusMode.turn(!state.on);
  },
};

export function useFocusMode(): FocusModeState {
  return useSyncExternalStore(focusMode.subscribe, focusMode.state, focusMode.state);
}
