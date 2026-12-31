import { FACT_GAP } from "@shared/factGap";
import { type CSSProperties, Fragment, useCallback, useLayoutEffect, useState } from "react";
import { useRestLabel } from "../design/core/restLabel";

export type SaidPart = { text: string; strong?: boolean; onRest?: boolean };

/** A subpixel of rounding is not a part that does not fit. */
const FIT_SLACK_PX = 0.5;

/**
 * Which parts the header draws in `room` px (INF-8181's plan, "Whole parts
 * only"): the parts in order, each whole, `gap` px between two drawn parts.
 * An `onRest` part is never drawn. The first part drawn always is, cut by
 * the header when even it does not fit; after it, the first part that does
 * not fit is left out with every part after it, so what shows keeps the
 * panel's order and never ends in a cut part.
 */
export function wholePartsShown(
  parts: readonly { width: number; onRest?: boolean | undefined }[],
  gap: number,
  room: number,
): boolean[] {
  let used: number | null = null;
  let full = false;
  return parts.map(({ width, onRest }) => {
    if (onRest || full) return false;
    const next: number = used === null ? width : used + gap + width;
    if (used !== null && next > room + FIT_SLACK_PX) {
      full = true;
      return false;
    }
    used = next;
    return true;
  });
}

/** A part the header leaves out: off the screen, still read by assistive technology. */
const LEFT_OUT: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

/**
 * Each part's width in px as `box` sets its type. A canvas measures them,
 * so a part left out needs no copy on the page that its text would join.
 * Null where nothing can measure (a page with no canvas).
 */
function partWidths(box: HTMLElement, parts: readonly SaidPart[]): number[] | null {
  const context = document.createElement("canvas").getContext?.("2d");
  if (!context) return null;
  const style = getComputedStyle(box);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  if (style.letterSpacing !== "normal") context.letterSpacing = style.letterSpacing;
  return parts.map((part) => context.measureText(part.text).width);
}

/**
 * What a collapsed panel said it holds, as short parts in the header
 * (`rail.summarize`): whole parts only (`wholePartsShown`) when `fit`, in
 * the room of the box around it, measured again whenever that room or the
 * type changes. While any
 * part is left out the summary is a Tab stop, and resting on it or its
 * focus shows every part whole in the app's own label (docs/keyboard.md,
 * "Facts shown on rest"); assistive technology reads every part from the
 * page, where a part left out stays.
 */
export function SaidParts({
  parts,
  fit,
  style,
}: {
  parts: readonly SaidPart[];
  /** Whether the room is the header's to share; a line beside the parts takes the cut instead. */
  fit: boolean;
  style?: CSSProperties;
}) {
  const whole = parts.map((part) => part.text).join(FACT_GAP);
  const restMarks = parts.map((part) => (part.onRest ? "1" : "0")).join("");
  const [box, setBox] = useState<HTMLElement | null>(null);
  // Before a measure every part but those said on rest is drawn, and the header cuts the line.
  const [shown, setShown] = useState<boolean[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `parts` is read through `whole` and `restMarks`, so a new array of the same words measures nothing new
  useLayoutEffect(() => {
    // The summary stays an inline box, so its focus ring rounds its letters
    // rather than the header's line, trimmed to their x-height; the room is
    // the box the header gives it, which cuts a lone part too long for it.
    const room = box?.parentElement;
    if (!box || !room || !fit) {
      setShown(null);
      return;
    }
    const measure = () => {
      const widths = partWidths(box, parts);
      if (!widths) return setShown(null);
      const gap = partWidths(box, [{ text: FACT_GAP }])?.[0] ?? 0;
      const next = wholePartsShown(
        widths.map((width, index) => ({ width, onRest: parts[index]?.onRest })),
        gap,
        room.clientWidth,
      );
      setShown((last) =>
        last && last.length === next.length && last.every((value, i) => value === next[i])
          ? last
          : next,
      );
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(room);
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", measure);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener?.("loadingdone", measure);
    };
  }, [box, fit, whole, restMarks]);
  const drawn = parts.map((part, index) => shown?.[index] ?? !part.onRest);
  const leftOut = drawn.some((isDrawn) => !isDrawn);
  const rest = useRestLabel(leftOut ? whole : undefined, { fact: true });
  const restRef = rest.ref;
  const ref = useCallback(
    (node: HTMLElement | null) => {
      setBox(node);
      restRef(node);
    },
    [restRef],
  );
  let before = false;
  return (
    <span
      data-panel-summary=""
      data-panel-summary-left-out={leftOut ? "" : undefined}
      {...rest}
      ref={ref}
      tabIndex={leftOut ? 0 : undefined}
      style={style}
    >
      {parts.map((part, index) => {
        const isDrawn = drawn[index] === true;
        const gap = isDrawn && before;
        if (isDrawn) before = true;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed row the panel says whole
          <Fragment key={index}>
            {index > 0 && (
              <span data-panel-summary-gap="" style={gap ? undefined : LEFT_OUT}>
                {FACT_GAP}
              </span>
            )}
            <span
              data-panel-summary-part=""
              data-strong={part.strong ? "" : undefined}
              data-left-out={isDrawn ? undefined : ""}
              style={isDrawn ? { color: part.strong ? "var(--fg-1)" : undefined } : LEFT_OUT}
            >
              {part.text}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}
