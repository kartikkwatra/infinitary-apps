import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useRef, useState } from "react";
import { useRestLabelWith } from "../design/core/restLabel";

/**
 * The address in the task browser's row (docs/task-browser.md, "Typing an
 * address"; the design skill's TaskBrowser page): the page's host in mono,
 * the rest of its address quieter, then what the crewmate just did. One
 * field holds them: while the captain holds the page they type or paste an
 * address there and Enter opens it; while they watch it is read-only, and a
 * click selects the whole address for copying.
 *
 * The field is one input over the drawn address. At rest its own text is
 * clear and the drawing shows; focused, the drawing hides and the input
 * shows the whole address, selected, so typing or pasting replaces it. No
 * suggestions or history: what they type stays in the field until Enter
 * sends it once, and nothing here keeps it.
 */

const MONO: React.CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: "var(--text-xs)",
  whiteSpace: "nowrap",
};

const CUT: React.CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 };

/**
 * Why an address the captain typed did not open, for the line under the row,
 * with what they typed, since that load's failed https form may land after
 * the answer; and, when https did not answer at a public site, the same
 * address again for Open over http (docs/task-browser.md, "Open over http").
 */
export type AddressRefusal = { text: string; typed?: string; http?: string };

/** The address after its host: path, query and fragment, as the field draws them at rest. */
export function addressRest(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return rest === "/" ? "" : rest;
  } catch {
    return "";
  }
}

export function TaskBrowserAddress({
  taskId,
  url,
  site,
  notSecure,
  did,
  typable,
  readOnlyWhy,
  page,
  onRefusal,
}: {
  taskId: string;
  url: string;
  site: string;
  /** The page is a website over plain http: the field says Not secure before its host. */
  notSecure?: boolean;
  /** What the crewmate just did, or why it paused for the captain's help. */
  did?: string | undefined;
  /** The captain holds the page and changes are on: what they type opens. */
  typable: boolean;
  /** Why the field takes no typing, as Back's label says why it is off. */
  readOnlyWhy?: string | undefined;
  /** The page that takes the captain's keys back after Enter or Escape. */
  page: () => HTMLElement | null;
  /** The line under the row: why an address did not open, or null to clear it. */
  onRefusal: (refusal: AddressRefusal | null) => void;
}) {
  /** What the field holds while it has focus; null at rest, when it draws the page's address. */
  const [draft, setDraft] = useState<string | null>(null);
  /** Each Enter's turn; only the newest one's answer moves focus or shows its line. */
  const sent = useRef(0);
  const [sending, setSending] = useState(false);
  /** A click that focused the field selects the whole address, not a caret where it landed. */
  const freshFocus = useRef(false);
  const field = useRef<HTMLInputElement | null>(null);
  const editing = draft !== null;
  const rest = addressRest(url);

  const handBack = () => {
    setDraft(null);
    page()?.focus();
  };
  const open = async (typed: string) => {
    const turn = ++sent.current;
    setSending(true);
    onRefusal(null);
    let refusal: AddressRefusal | null = null;
    try {
      const answer = await window.infinitary.browser.input(taskId, { kind: "open", url: typed });
      if (!answer.ok)
        refusal = { text: answer.text, typed, ...(answer.http ? { http: typed } : {}) };
    } catch (caught) {
      refusal = {
        text: (caught instanceof Error && caught.message) || m.cardBrowserAddressFailed(),
        typed,
      };
    }
    if (turn !== sent.current) return;
    setSending(false);
    if (refusal !== null) onRefusal(refusal);
    // A slow page may end its load after the captain moved on, to another place or to a new
    // address not yet sent: the keys and that edit stay where they are.
    else if (document.activeElement === field.current && field.current?.value.trim() === typed)
      handBack();
  };
  const label = useRestLabelWith(
    readOnlyWhy ? `${m.cardBrowserAddress()}${FACT_GAP}${readOnlyWhy}` : undefined,
    {},
    {
      ref: field,
      onFocus: (event) => {
        freshFocus.current = true;
        setDraft(url);
        event.currentTarget.select();
      },
      onBlur: () => setDraft(null),
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          // The page's own address comes back and the page takes the keys.
          event.preventDefault();
          event.stopPropagation();
          handBack();
          return;
        }
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const typed = (draft ?? "").trim();
        if (!typable || !typed) return;
        void open(typed);
      },
    },
  );

  return (
    <div
      data-browser-address=""
      data-browser-address-state={typable ? "yours" : "read-only"}
      style={{
        position: "relative",
        flex: "1 1 auto",
        minWidth: 0,
        alignSelf: "stretch",
        display: "flex",
        alignItems: "center",
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: "var(--space-2)",
          flex: "1 1 auto",
          minWidth: 0,
          paddingInline: "var(--space-1)",
          visibility: editing ? "hidden" : undefined,
        }}
      >
        {notSecure && (
          <span
            data-browser-not-secure=""
            style={{
              fontSize: "var(--text-xs)",
              color: "var(--warn)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {m.cardBrowserNotSecure()}
          </span>
        )}
        <span style={{ display: "flex", minWidth: 0, flexShrink: 1 }}>
          {/* The host never gives way; the rest of the address does. */}
          <span data-browser-site="" style={{ ...MONO, color: "var(--fg-1)", flexShrink: 0 }}>
            {site}
          </span>
          {rest && <span style={{ ...MONO, ...CUT, color: "var(--fg-3)" }}>{rest}</span>}
        </span>
        {did && (
          <span
            data-browser-did=""
            style={{
              ...CUT,
              whiteSpace: "nowrap",
              fontSize: "var(--text-sm)",
              color: "var(--fg-3)",
              flex: "1 1 0",
              flexShrink: 1000,
            }}
          >
            {FACT_GAP}
            {did}
          </span>
        )}
      </span>
      <input
        {...label}
        type="text"
        aria-label={m.cardBrowserAddress()}
        aria-description={
          [notSecure ? m.cardBrowserNotSecure() : undefined, did, readOnlyWhy]
            .filter(Boolean)
            .join(". ") || undefined
        }
        aria-busy={sending || undefined}
        readOnly={!typable}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        value={draft ?? url}
        onChange={(event) => {
          if (typable) setDraft(event.target.value);
        }}
        onMouseUp={(event) => {
          if (!freshFocus.current) return;
          freshFocus.current = false;
          event.preventDefault();
          event.currentTarget.select();
        }}
        onKeyUp={() => {
          freshFocus.current = false;
        }}
        style={{
          ...MONO,
          position: "absolute",
          inset: 0,
          width: "100%",
          margin: 0,
          // The same inset as the drawing, so the address stays put when focus comes.
          padding: "0 var(--space-1)",
          border: 0,
          borderRadius: "var(--radius-s)",
          outline: "none",
          background: "transparent",
          // At rest the drawing shows the address; focused, the field does.
          color: editing ? "var(--fg-1)" : "transparent",
          caretColor: editing && typable ? "var(--fg-1)" : "transparent",
          cursor: typable ? "text" : "default",
        }}
      />
    </div>
  );
}
