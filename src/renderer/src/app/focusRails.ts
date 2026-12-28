import { useSyncExternalStore } from "react";
import { focusMode } from "./focusMode";
import { useShellStore } from "./store";

/**
 * Whether focus mode has the side panels closed (docs/project-focus.md,
 * "Focus mode"). No saved panel state ever changes. The captain's choice to
 * keep the panels is saved in the look; a panel asked into sight is window
 * memory only, and brings both sides back until focus goes off or the control
 * hides them.
 */

let asked = false;
let closed = false;
let started = false;
const listeners = new Set<() => void>();

function update(): void {
  if (!focusMode.isOn()) asked = false;
  const next = focusMode.isOn() && !asked && !useShellStore.getState().panelsInFocus;
  if (next === closed) return;
  closed = next;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  focusMode.subscribe(update);
  useShellStore.subscribe(update);
  update();
}

export const focusRails = {
  subscribe(listener: () => void): () => void {
    start();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  closed(): boolean {
    return closed;
  },
  /** A panel's command asked for its panel: it cannot answer from a closed side. */
  bring(): void {
    if (!focusMode.isOn()) return;
    asked = true;
    update();
  },
  /** The captain's show or hide: saved, and it ends a panel command's visit. */
  toggle(): void {
    if (!focusMode.isOn()) return;
    start();
    const show = closed;
    asked = false;
    const look = useShellStore.getState();
    if (look.panelsInFocus !== show) look.setPanelsInFocus(show);
    update();
  },
};

export function useFocusRailsClosed(): boolean {
  return useSyncExternalStore(focusRails.subscribe, focusRails.closed, focusRails.closed);
}
