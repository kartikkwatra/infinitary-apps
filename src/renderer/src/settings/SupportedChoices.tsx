import type { CSSProperties, ReactNode } from "react";
import { Button } from "../design";

/**
 * The rows of a list of every supported choice, ready or locked
 * (`.claude/skills/infinitary-design/components/core/SupportedChoices.prompt.md`):
 * Live voice and Decisions draw their lists from these, so the two read alike.
 */

export const CHOICE_LABEL_STYLE = {
  fontSize: "var(--text-xs)",
  fontWeight: 500,
  letterSpacing: "var(--tracking-label)",
  textTransform: "uppercase",
  color: "var(--fg-3)",
} as const;

export const CHOICE_NOTE_STYLE: CSSProperties = {
  fontSize: "var(--text-xs)",
  color: "var(--fg-3)",
};

/** One choice in the list: a radio row with its name, what it does and costs, and its own status line. */
export function ChoiceRow({
  checked,
  disabled,
  name,
  label,
  about,
  warning,
  status,
  data,
  onPick,
}: {
  checked: boolean;
  disabled: boolean;
  name: string;
  /** Its name with its provider, where the row's own name leaves the provider out. */
  label?: string;
  about: string;
  warning?: string;
  status?: string | undefined;
  data: Record<string, string>;
  onPick: () => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
      <Button
        variant="ghost"
        size="sm"
        role="radio"
        aria-checked={checked}
        {...(label ? { "aria-label": label } : {})}
        disabled={disabled}
        onClick={onPick}
        {...data}
        style={{
          justifyContent: "flex-start",
          height: "auto",
          paddingBlock: 6,
          textAlign: "start",
          whiteSpace: "normal",
          lineHeight: 1.4,
          flexShrink: 1,
          width: "100%",
        }}
      >
        <span style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0 }}>
          <span
            aria-hidden="true"
            style={{
              flexShrink: 0,
              marginBlockStart: 3,
              width: 10,
              height: 10,
              borderRadius: "50%",
              border: `1px solid ${checked ? "var(--accent)" : "var(--line-2)"}`,
              background: checked ? "var(--accent)" : "transparent",
            }}
          />
          <span
            style={{ display: "flex", flexDirection: "column", alignItems: "start", minWidth: 0 }}
          >
            <span style={{ color: "var(--fg-1)" }}>{name}</span>
            <span style={{ ...CHOICE_NOTE_STYLE, whiteSpace: "normal" }}>{about}</span>
            {warning && (
              <span style={{ ...CHOICE_NOTE_STYLE, color: "var(--warn)" }}>{warning}</span>
            )}
          </span>
        </span>
      </Button>
      <div
        role="status"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "var(--text-xs)",
          color: "var(--fg-2)",
          paddingInlineStart: 30,
        }}
      >
        {status}
      </div>
    </div>
  );
}

/** A provider's part of the list: a hairline, its name, its state in mono, any key menu, then its rows. */
export function ChoiceProvider({
  name,
  state,
  tone,
  menu,
  data,
  children,
}: {
  name: string;
  state: string;
  tone: "ok" | "muted" | "danger";
  menu?: ReactNode;
  data: Record<string, string>;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={name}
      {...data}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        borderBlockStart: "1px solid var(--line-1)",
        paddingBlockStart: 6,
        marginBlockStart: 4,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 24 }}>
        <span style={CHOICE_LABEL_STYLE}>{name}</span>
        <span
          style={{
            ...CHOICE_NOTE_STYLE,
            fontFamily: "var(--font-mono)",
            color:
              tone === "ok" ? "var(--ok)" : tone === "danger" ? "var(--danger)" : "var(--fg-3)",
            flex: 1,
          }}
        >
          {state}
        </span>
        {menu}
      </div>
      {children}
    </section>
  );
}

/** A choice nothing here can pick yet: what it would offer, what it needs, why, and its one step. */
export function LockedChoice({
  names,
  need,
  warnings,
  act,
  data,
}: {
  names: string;
  need: string;
  /** Why a sign-in or key the person has does not count, and any other line in their terms. */
  warnings: readonly string[];
  act?: { label: string; data: Record<string, string>; onPress: () => void } | undefined;
  data: Record<string, string>;
}) {
  return (
    <div
      {...data}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        paddingInlineStart: 30,
        paddingBlock: 4,
        minWidth: 0,
      }}
    >
      <span style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>{names}</span>
        <span style={CHOICE_NOTE_STYLE}>{need}</span>
        {warnings.map((line) => (
          <span key={line} style={{ ...CHOICE_NOTE_STYLE, color: "var(--warn)" }}>
            {line}
          </span>
        ))}
      </span>
      {act && (
        <Button variant="secondary" size="sm" {...act.data} onClick={act.onPress}>
          {act.label}
        </Button>
      )}
    </div>
  );
}
