import type { ReactNode } from "react";
import { RowTitle } from "./RowTitle";
import { SettingError } from "./settingRows";

/** One setting on a project's page: its name, what it does behind an info mark, and its control. */
export function PolicyRow({
  title,
  note,
  line,
  error,
  control,
  wrapsBesideControl,
}: {
  title: string;
  /** What the setting does, in the info mark beside its name. */
  note?: string | undefined;
  /** What a person needs before touching it, such as when it was turned off, always in view. */
  line?: ReactNode;
  /** Why the last press on its control was not made. */
  error?: string | undefined;
  control: ReactNode;
  /**
   * Words that can run long wrap beside the control, which keeps its place at
   * the row's end until the words would be narrower than the Keyboard tab's
   * rows allow (INF-2114: Require pull request checks names when and by whom).
   */
  wrapsBesideControl?: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "10px 0",
        borderTop: "1px solid var(--line-1)",
        flexWrap: "wrap",
      }}
    >
      <div
        style={{
          minWidth: 0,
          ...(wrapsBesideControl ? { flex: "1 1 calc(var(--space-9) * 2)" } : {}),
        }}
      >
        <RowTitle title={title} note={note} />
        {line && <div style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>{line}</div>}
      </div>
      {control}
      {error && (
        <div style={{ flexBasis: "100%" }}>
          <SettingError error={error} />
        </div>
      )}
    </div>
  );
}
