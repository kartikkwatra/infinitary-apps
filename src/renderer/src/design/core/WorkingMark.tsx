import * as m from "@shared/i18n/messages.generated";

/**
 * What stands beside a control whose press only the first mate's computer can
 * judge, from the press until its answer: the words a pending `Button` reads,
 * for a control with no label of its own to change (design skill `Switch`).
 */
export function WorkingMark() {
  return (
    <span
      role="status"
      data-working=""
      style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)", whiteSpace: "nowrap" }}
    >
      {m.uiButtonPending()}
    </span>
  );
}
