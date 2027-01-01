import { focusMode } from "./focusMode";
import { stackEntry } from "./stack";
import type { ShellState } from "./store";

/**
 * Holds cards that ask nothing while focus mode is on (docs/project-focus.md,
 * "Focus mode"). Paging sends no cards snapshot, so a note the captain has
 * finished reading leaves the stack here, not at the next card's arrival.
 */
export function followFocusMode(
  get: () => Pick<ShellState, "applyHold">,
  subscribe: (listener: (now: ShellState, before: ShellState) => void) => void,
): void {
  focusMode.subscribe(() => get().applyHold());
  subscribe((now, before) => {
    if (!focusMode.isOn() || now.cards !== before.cards || now.cardIndex === before.cardIndex)
      return;
    if (stackEntry(now)?.id !== stackEntry(before)?.id) get().applyHold();
  });
}
