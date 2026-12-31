import type React from "react";
import { CallChip, OtherCallChip } from "../design/voice/CallControls";
import { useCardMaximized } from "./stage/cardMaximized";
import { useCallFace, useOtherCallFace } from "./useCallFace";

/** The top bar's control after the chip, or the last one before it. */
export function besideChip(chip: HTMLElement): HTMLElement | undefined {
  const bar = chip.closest("[data-topbar]");
  const others = [...(bar?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])].filter(
    (button) => !chip.contains(button) && button.checkVisibility(),
  );
  const after = others.find(
    (button) => chip.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  return after ?? others.at(-1);
}

/** The chip of the call on here or on another device, while Settings or a maximized card covers the message box. */
export function CoveredCall({ covered, style }: { covered: boolean; style: React.CSSProperties }) {
  const call = useCallFace();
  const other = useOtherCallFace();
  const maximized = useCardMaximized();
  if (!covered && !maximized) return null;
  if (call) return <CallChip call={call} style={style} leavesFocusTo={besideChip} />;
  return other ? <OtherCallChip call={other} style={style} leavesFocusTo={besideChip} /> : null;
}
