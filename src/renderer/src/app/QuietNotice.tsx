import * as m from "@shared/i18n/messages.generated";
import { useRef } from "react";
import { Button } from "../design";
import { type LeavesFocusTo, useLeavesFocusTo } from "../design/focus";
import { changesOff } from "../devices/viewWords";
import { pressInterrupt } from "./interrupt";
import { NoticeStrip } from "./NoticeStrip";
import { useShellStore } from "./store";

/**
 * The line under the message box once the first mate has said nothing for
 * three minutes (docs/composer.md, "Interrupting your first mate"). It goes
 * by itself at the first mate's next sign of life. The app ends no turn on
 * its own, so the line never says it will.
 */
export function QuietNotice({
  width,
  leavesFocusTo,
}: {
  width: string;
  leavesFocusTo?: LeavesFocusTo;
}) {
  const minutes = useShellStore((s) =>
    s.firstmateTurn?.stopping ? undefined : s.firstmateTurn?.quietMinutes,
  );
  if (minutes === undefined) return null;
  return <QuietLine width={width} minutes={minutes} leavesFocusTo={leavesFocusTo} />;
}

/** Mounted only while there is a line, so its going hands the keyboard on. */
function QuietLine({
  width,
  minutes,
  leavesFocusTo,
}: {
  width: string;
  minutes: number;
  leavesFocusTo: LeavesFocusTo | undefined;
}) {
  const off = useShellStore((s) => changesOff(s.thisMac));
  const ref = useRef<HTMLDivElement>(null);
  useLeavesFocusTo(ref, leavesFocusTo);
  return (
    <NoticeStrip ref={ref} width={width} data-firstmate-quiet={minutes}>
      <span
        role="status"
        aria-live="polite"
        style={{ flex: 1, fontSize: "var(--text-sm)", color: "var(--fg-2)" }}
      >
        {m.shellFirstmateQuiet({ count: minutes })}
      </span>
      {!off && (
        <Button variant="secondary" size="sm" onClick={pressInterrupt}>
          {m.shellFirstmateQuietInterrupt()}
        </Button>
      )}
    </NoticeStrip>
  );
}
