import { useSyncExternalStore } from "react";
import { focusMode } from "./focusMode";

/**
 * Whether focus mode has the side panels closed (docs/project-focus.md,
 * "Focus mode"). Window memory only, so no saved panel state ever changes: a
 * panel asked into sight brings both sides back until focus goes off.
 */

let asked = false;
let closed = false;
let started = false;
const listeners = new Set<() => void>();

function update(): void {
  if (!focusMode.isOn()) asked = false;
  const next = focusMode.isOn() && !asked;
  if (next === closed) return;
  closed = next;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  focusMode.subscribe(update);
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
};

export function useFocusRailsClosed(): boolean {
  return useSyncExternalStore(focusRails.subscribe, focusRails.closed, focusRails.closed);
}
