import { sentenceCase } from "@shared/sentenceCase";
import type React from "react";

export type MicroLabelProps = {
  children?: React.ReactNode;
  /** A count beside the label, rendered in dim mono (data is always mono). */
  count?: number | string;
  style?: React.CSSProperties;
};

/**
 * The label over a region (design skill, CONTENT FUNDAMENTALS, "Labels"):
 * sentence case, `--text-sm`, weight 500, tertiary, as the Tasks panel's
 * group headers paint it. It is how a panel names a region without giving
 * it a heading.
 */
export function MicroLabel({ children, count, style }: MicroLabelProps) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)", ...style }}>
      <span
        style={{
          fontSize: "var(--text-sm)",
          fontWeight: 500,
          color: "var(--fg-3)",
        }}
      >
        {typeof children === "string" ? sentenceCase(children) : children}
      </span>
      {count !== undefined && (
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-xs)",
            color: "var(--fg-3)",
          }}
        >
          {count}
        </span>
      )}
    </span>
  );
}
