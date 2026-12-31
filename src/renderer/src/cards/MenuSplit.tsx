import type { CardAction } from "@shared/cards";
import type React from "react";
import { type RefObject, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { type CascadeItem, MenuCascade } from "../design/core/MenuCascade";
import { useRestLabelWith } from "../design/core/restLabel";

/** The chevron segment's width, and how far short of the pill's top and bottom the hairline stops. */
const CHEVRON_WIDTH = 30;
const HAIRLINE_INSET = 8;

/** The attribute a command finds the shown card's chevron by; its value is that command (`MENU_COMMANDS`). */
export const MENU_CHEVRON = "data-card-menu-chevron";

/**
 * Which command opens each menu. A ready plan card carries two, on Critique
 * and on its approval, so each needs a key of its own.
 */
const MENU_COMMANDS = {
  "review-model": "cards.review-model",
  allow: "cards.review-model",
  build: "cards.build-settings",
} as const;

/** The card's footer button, given the words and the style that make it the pill's first half. */
export type SplitHalf = (half: {
  words: React.ReactNode;
  style: React.CSSProperties;
}) => React.ReactNode;

/**
 * A card's footer button with a menu (design skill Button, "A split
 * button"), drawn as one pill whose border wraps the words and a chevron
 * segment, parted by a hairline. The words half is the card's own footer
 * button and presses as it always has; the chevron is its own Tab stop that
 * opens the menu, which ↓ on it and its command open too, and Delete
 * or Backspace on it clears a pick. A pick only sets what the press will use.
 * `ReviewModelSplit` picks a model, `AllowSplit` a kind of yes, `BuildSplit`
 * settings for the builds an approval files.
 */
export function MenuSplit({
  mark,
  variant,
  busy,
  words,
  chevronLabel,
  menuLabel,
  items,
  picked,
  onClear,
  onOpen,
  onPointed,
  children,
}: {
  /** Names this menu's parts in the page: `data-<mark>-split`, `-hairline` and `-menu`. */
  mark: keyof typeof MENU_COMMANDS;
  variant: NonNullable<CardAction["variant"]>;
  /** The card's press is in flight: the chevron waits with the button. */
  busy: boolean;
  words: React.ReactNode;
  chevronLabel: string;
  menuLabel: string;
  items: readonly CascadeItem[];
  /** Something other than the button's own start is picked, which `onClear` takes back. */
  picked: boolean;
  onClear: () => void;
  onOpen?: () => void;
  onPointed?: () => void;
  children: SplitHalf;
}) {
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState<"words" | "chevron" | null>(null);
  const trigger: RefObject<HTMLButtonElement | null> = useRef<HTMLButtonElement>(null);
  const { keys, "aria-keyshortcuts": shortcuts } = useCommandKeys(MENU_COMMANDS[mark]);

  const show = () => {
    setOpen(true);
    onOpen?.();
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const rest = useRestLabelWith<HTMLButtonElement>(
    chevronLabel,
    { keys },
    {
      ref: trigger,
      onPointerEnter: () => setLit("chevron"),
      onPointerLeave: () => setLit(null),
      onKeyDown: (event) => {
        if (event.key === "ArrowDown" && !open) {
          event.preventDefault();
          show();
        } else if ((event.key === "Delete" || event.key === "Backspace") && picked) {
          event.preventDefault();
          onClear();
        }
      },
    },
  );

  const primary = variant === "primary";
  const border = variant === "danger" ? "var(--danger)" : primary ? "transparent" : "var(--line-2)";
  const litBackground = primary
    ? "var(--accent-hover)"
    : variant === "danger"
      ? "var(--danger-dim)"
      : "var(--bg-3)";
  const radius = "calc(var(--radius-m) - 1px)";
  return (
    <span
      {...{ [`data-${mark}-split`]: "" }}
      style={{
        display: "inline-flex",
        alignItems: "stretch",
        position: "relative",
        maxWidth: "100%",
        minWidth: 0,
        flexShrink: 0,
        border: `1px solid ${border}`,
        borderRadius: "var(--radius-m)",
        background: primary ? "var(--accent)" : "transparent",
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only tracks the pointer to light its half */}
      <span
        style={{ display: "inline-flex", minWidth: 0 }}
        onPointerEnter={() => setLit("words")}
        onPointerLeave={() => setLit(null)}
      >
        {children({
          words,
          style: {
            border: 0,
            borderStartStartRadius: radius,
            borderEndStartRadius: radius,
            borderStartEndRadius: 0,
            borderEndEndRadius: 0,
            // Whole words: a long name moves the button down a row, never splits a word.
            whiteSpace: "normal",
            overflowWrap: "normal",
          },
        })}
      </span>
      <span
        aria-hidden="true"
        {...{ [`data-${mark}-hairline`]: "" }}
        style={{
          alignSelf: "stretch",
          width: 1,
          margin: `${HAIRLINE_INSET}px 0`,
          background: "var(--line-2)",
          visibility: lit ? "hidden" : "visible",
        }}
      />
      <button
        {...rest}
        type="button"
        {...{ [`data-${mark}-menu`]: "", [MENU_CHEVRON]: MENU_COMMANDS[mark] }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={chevronLabel}
        aria-keyshortcuts={shortcuts}
        disabled={busy}
        onClick={() => (open ? close() : show())}
        style={{
          width: CHEVRON_WIDTH,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          border: 0,
          padding: 0,
          cursor: busy ? "default" : "pointer",
          color: primary ? "var(--on-accent)" : "var(--fg-2)",
          background: lit === "chevron" && !busy ? litBackground : "transparent",
          borderStartEndRadius: radius,
          borderEndEndRadius: radius,
          opacity: busy ? 0.4 : 1,
          transition: "background var(--dur-fast) var(--ease-out)",
        }}
      >
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <MenuCascade
        open={open}
        label={menuLabel}
        items={items}
        trigger={trigger}
        onClose={close}
        onPointed={onPointed}
      />
    </span>
  );
}
