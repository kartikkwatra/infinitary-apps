import * as m from "@shared/i18n/messages.generated";
import { IconButton } from "../design";
import { focusMode, useFocusMode } from "./focusMode";
import { useCommandKeys } from "./keyHints";

/** A moon, the usual mark for do not disturb: a ring reads as the pill's waiting mark. */
export function FocusGlyph({ on }: { on: boolean }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill={on ? "var(--accent)" : "none"}
      stroke={on ? "var(--accent)" : "currentColor"}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

/** The focus switch beside the project pill (docs/project-focus.md, "Focus mode"). */
export function FocusModeButton() {
  const { on } = useFocusMode();
  const keys = useCommandKeys("focus-mode.toggle");
  return (
    <IconButton
      label={on ? m.focusModeTurnOff() : m.focusModeTurnOn()}
      size={26}
      aria-pressed={on}
      data-focus-mode-switch=""
      onClick={() => focusMode.toggle()}
      {...keys}
    >
      <FocusGlyph on={on} />
    </IconButton>
  );
}
