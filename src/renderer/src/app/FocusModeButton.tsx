import * as m from "@shared/i18n/messages.generated";
import { IconButton } from "../design";
import { focusMode, useFocusMode } from "./focusMode";
import { useCommandKeys } from "./keyHints";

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
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke={on ? "var(--accent)" : "currentColor"}
        strokeWidth={2}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="3" fill={on ? "var(--accent)" : "none"} />
      </svg>
    </IconButton>
  );
}
