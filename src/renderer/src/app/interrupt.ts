import type React from "react";
import { thisDesktop } from "../design/core/desktop";
import type { VoiceInputProps } from "../design/voice/VoiceInput";
import { changesOff } from "../devices/viewWords";
import { useShellStore } from "./store";

/** Interrupting the first mate's turn from a window (docs/composer.md, "Interrupting your first mate"). */

export function pressInterrupt(): void {
  void useShellStore.getState().interruptFirstmate();
}

/** What the message box offers of it: the window's box and the card overlay's alike. */
export function useMessageBoxInterrupt(): VoiceInputProps["interrupt"] {
  const offered = useShellStore((s) => s.firstmateTurn?.offered === true && !changesOff(s.thisMac));
  const stopping = useShellStore((s) => s.firstmateTurn?.stopping === true);
  return offered ? { onInterrupt: pressInterrupt, stopping } : undefined;
}

type FieldKey = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing"
>;

/**
 * ⌃C in the message box, as in a CLI agent and the Crewmate tab. Where
 * Ctrl+C also copies, words picked in the field are copied instead.
 */
export function isInterruptKey(
  event: FieldKey,
  field: Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd">,
): boolean {
  return (
    event.key.toLowerCase() === "c" &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing &&
    (thisDesktop().mac || field.selectionStart === field.selectionEnd)
  );
}

/**
 * Runs the message box's ⌃C while a turn runs; true when the key was spent on
 * it. A held key's repeats are spent and press nothing: the next turn can
 * start under them, and one press ends one turn.
 */
export function interruptFromField(
  event: React.KeyboardEvent,
  field: HTMLTextAreaElement,
): boolean {
  if (event.target !== field || !useShellStore.getState().firstmateTurn) return false;
  if (!isInterruptKey(event.nativeEvent, field)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.nativeEvent.repeat) pressInterrupt();
  return true;
}
