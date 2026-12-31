import type React from "react";
import { type Ref, useEffect, useLayoutEffect, useState } from "react";
import { useShellStore } from "./store";

/** The least room under the message box a hint stands in: its own height, and air to the box and the window's edge. */
const ROOM_BELOW_PX = 64;

/**
 * Where a key hint stands: at the bottom of the window, or above the message
 * box in the line of the captain's last choice (`line`), or, where the first
 * mate's reply shows there, in the line of the captain's own words over it
 * (`words`).
 */
type HintPlace = "bottom" | "line" | "words";

/** From the message box's top edge to the row, centred on the line it stands in for (./promptGeometry). */
const ABOVE_BOX_PX = { line: 7, words: 29 } as const;

const REPLY = "[data-last-turn-pair]:not([data-older], [data-leaving], [data-fading]) .row.mate";

function readPlace(): HintPlace {
  const root = document.documentElement;
  const dock = document.querySelector<HTMLElement>("[data-prompt-dock]");
  // Settings has no message box, and a maximized card and the first launch hide theirs.
  if (!dock || dock.hasAttribute("data-gate-up") || root.hasAttribute("data-card-maximized"))
    return "bottom";
  const style = getComputedStyle(root);
  const floor = Number.parseFloat(style.getPropertyValue("--prompt-floor")) || 0;
  const notices = Number.parseFloat(style.getPropertyValue("--prompt-notices")) || 0;
  if (floor - notices >= ROOM_BELOW_PX) return "bottom";
  return dock.querySelector(REPLY)?.hasChildNodes() ? "words" : "line";
}

/** The hints drawn now above the box, whose line the last turn leaves to them (lastTurn.css). */
const above = new Map<object, Exclude<HintPlace, "bottom">>();
function mark(owner: object, place: HintPlace | null): void {
  if (place === null || place === "bottom") above.delete(owner);
  else above.set(owner, place);
  const newest = [...above.values()].at(-1);
  if (newest) document.documentElement.setAttribute("data-key-hint-above", newest);
  else document.documentElement.removeAttribute("data-key-hint-above");
}

function useHintPlace(): HintPlace {
  const home = useShellStore((s) => s.view === "home");
  const [read, setRead] = useState<HintPlace>("bottom");
  const place = home ? read : "bottom";
  useLayoutEffect(() => {
    if (!home) return;
    const measure = () => setRead(readPlace());
    measure();
    window.addEventListener("resize", measure);
    // The floor and the notices' height are written on the root's own style.
    const root = new MutationObserver(measure);
    root.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "data-card-maximized", "data-card-stack-open"],
    });
    // A reply arriving or leaving above the box.
    const turns = new MutationObserver(measure);
    const dock = document.querySelector("[data-prompt-dock]");
    if (dock) turns.observe(dock, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("resize", measure);
      root.disconnect();
      turns.disconnect();
    };
  }, [home]);
  const [owner] = useState(() => ({}));
  useLayoutEffect(() => mark(owner, place), [owner, place]);
  useEffect(() => () => mark(owner, null), [owner]);
  return place;
}

/**
 * The box both key hints draw in (design skill
 * `components/core/KeyReminder.prompt.md` and `NextKeysHint.prompt.md`;
 * docs/keyboard.md, "Where a hint stands"): at the bottom of the window where
 * it is clear of the message box, and otherwise one 28 px row above the box,
 * as wide as its words. It takes no pointer. `wide` spans the window at the
 * bottom, as the list of next keys does.
 */
export function KeyHintBox({
  wide = false,
  boxRef,
  children,
  ...attributes
}: {
  wide?: boolean;
  boxRef?: Ref<HTMLDivElement>;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "style"> &
  Record<`data-${string}`, string>) {
  const place = useHintPlace();
  const cardShift = useShellStore((s) => s.cardColumnShift);
  const stands: React.CSSProperties =
    place === "bottom"
      ? {
          bottom: "var(--space-3)",
          padding: "var(--space-2) var(--space-3)",
          alignItems: "baseline",
          ...(wide
            ? { left: "var(--space-4)", right: "var(--space-4)" }
            : {
                left: "50%",
                transform: "translateX(-50%)",
                maxWidth: "calc(100% - 2 * var(--space-4))",
              }),
        }
      : {
          // Centred on the message box, which follows the card's column, and never past the window.
          left: `calc(var(--space-4) + ${2 * Math.max(0, cardShift)}px)`,
          right: `calc(var(--space-4) + ${2 * Math.max(0, -cardShift)}px)`,
          width: "fit-content",
          marginInline: "auto",
          bottom: `calc(var(--prompt-floor) + var(--prompt-height) + var(--prompt-growth) + ${ABOVE_BOX_PX[place]}px)`,
          boxSizing: "border-box",
          minHeight: 28,
          padding: "0 var(--space-3)",
          alignItems: "center",
        };
  return (
    <div
      ref={boxRef}
      data-key-hint-place={place}
      {...attributes}
      style={{
        position: "absolute",
        ...stands,
        display: "flex",
        flexWrap: "wrap",
        columnGap: wide ? "var(--space-4)" : "var(--space-3)",
        rowGap: wide && place === "bottom" ? "var(--space-2)" : "var(--space-1)",
        background: "var(--bg-1)",
        border: "1px solid var(--line-1)",
        borderRadius: "var(--radius-m)",
        boxShadow: "var(--shadow-2)",
        pointerEvents: "none",
        fontSize: "var(--text-sm)",
      }}
    >
      {children}
    </div>
  );
}
