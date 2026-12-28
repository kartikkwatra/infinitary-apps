import * as m from "@shared/i18n/messages.generated";
import { IconButton } from "../design";
import { focusMode, useFocusMode } from "./focusMode";
import { focusRails, useFocusRailsClosed } from "./focusRails";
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

/** Two side columns, filled while they are on screen. */
function PanelsGlyph({ shown }: { shown: boolean }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke={shown ? "var(--accent)" : "currentColor"}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shown && (
        <path
          d="M3 4h6v16H3zM15 4h6v16h-6z"
          fill="var(--accent)"
          fillOpacity={0.35}
          stroke="none"
        />
      )}
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M15 4v16" />
    </svg>
  );
}

/** Shows or hides the side panels focus mode closes; drawn only while focus is on. */
function FocusPanelsButton() {
  const shown = !useFocusRailsClosed();
  const keys = useCommandKeys("focus-mode.panels");
  return (
    <IconButton
      label={shown ? m.focusModeHidePanels() : m.focusModeShowPanels()}
      size={26}
      aria-pressed={shown}
      data-focus-panels-switch=""
      onClick={() => focusRails.toggle()}
      {...keys}
    >
      <PanelsGlyph shown={shown} />
    </IconButton>
  );
}

/** The focus switch beside the project pill (docs/project-focus.md, "Focus mode"). */
export function FocusModeButton() {
  const { on } = useFocusMode();
  const keys = useCommandKeys("focus-mode.toggle");
  return (
    <>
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
      {on && <FocusPanelsButton />}
    </>
  );
}
