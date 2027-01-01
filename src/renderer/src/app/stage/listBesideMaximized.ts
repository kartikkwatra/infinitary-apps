import { TOP_BAR_HEIGHT } from "@shared/macWindowButtons";
import { type CSSProperties, useLayoutEffect } from "react";
import { THREAD_STAGE_MARGIN } from "../../cards/threadGeometry";
import { firstTabbable, lastTabbable } from "../regions";
import type { ShellLayout } from "../shellLayout";
import { useShellStore } from "../store";
import { STAGE_TOP } from "./entryView";
import {
  CARD_COLUMN,
  COLUMN_GAP,
  type ColumnPlace,
  LIST_COLUMN,
  maximizedList,
} from "./viewColumns";

/**
 * The card's column as the thread ladder reads it (`entryView`): a stage a
 * full-size card wide with its margin and no docked panels.
 */
export const CARD_COLUMN_LAYOUT: ShellLayout = {
  windowWidth: CARD_COLUMN + THREAD_STAGE_MARGIN,
  left: 0,
  right: 0,
  railsWidth: 0,
  panelsWidth: 0,
};

/**
 * The stack's own lane under a maximized card: its 10 px of air and the 28 px
 * row of the pager or the view switch.
 */
const STACK_LANE = 40;
/**
 * The room a maximized card has, top to bottom: the window less the top bar,
 * 16 px of air at each end, and the stack's lane whenever the stack draws one
 * (`drawsLane`). It is the stage's `--card-max-height` while the card is
 * maximized, so every card's own cap (`CARD_MAX_HEIGHT`) reads it.
 */
export const maximizedHeight = (lane: boolean) =>
  `calc(100vh - ${TOP_BAR_HEIGHT}px - 2 * var(--space-4)${lane ? ` - ${STACK_LANE}px` : ""})`;

/** The docked panels' width on the screen's left and right. */
export function sidePanels(layout: ShellLayout): [left: number, right: number] {
  // The rails are laid out from the start of a line, so a right-to-left
  // window has the "left" rail on the right of the screen.
  return document.documentElement.dir === "rtl"
    ? [layout.right, layout.left]
    : [layout.left, layout.right];
}

/**
 * Where the list and a maximized card stand side by side, or null where the
 * card stands alone. `wanted` says the stage would have the list there; the
 * room decides. While it stands, the view keys reach the list
 * (`listBesideMaximized`), and a side with no open panel hides its collapsed
 * headers, whose room the list and the card take.
 */
export function useListBeside(wanted: boolean, layout: ShellLayout) {
  const beside = wanted ? maximizedList(layout.windowWidth, ...sidePanels(layout)) : null;
  const listBeside = beside !== null;
  useLayoutEffect(() => {
    useShellStore.setState({ listBesideMaximized: listBeside });
    return () => useShellStore.setState({ listBesideMaximized: false });
  }, [listBeside]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-list-covers-left-rail", listBeside && layout.left === 0);
    root.toggleAttribute("data-list-covers-right-rail", listBeside && layout.right === 0);
    return () => {
      root.removeAttribute("data-list-covers-left-rail");
      root.removeAttribute("data-list-covers-right-rail");
    };
  }, [listBeside, layout.left, layout.right]);
  return (
    beside && {
      left: beside.left,
      cardCenter: beside.left + LIST_COLUMN + COLUMN_GAP + beside.card / 2,
      // The room after the list is the card's stage, with no panels in it.
      layout: { ...CARD_COLUMN_LAYOUT, windowWidth: beside.card + THREAD_STAGE_MARGIN },
    }
  );
}

/**
 * The list's column: in its place among the side-by-side columns, else level
 * with the maximized card it stands beside and up to that card's height.
 */
export function listColumnStyle(
  place: ColumnPlace | undefined,
  maximized: { top: string; left: number | undefined; maxHeight: string },
): CSSProperties {
  return {
    position: "fixed",
    width: LIST_COLUMN,
    outline: "none",
    ...(place
      ? { top: STAGE_TOP, left: `calc(50% + ${place.left}px)`, transform: "translateY(-50%)" }
      : { top: maximized.top, left: maximized.left, "--card-max-height": maximized.maxHeight }),
  } as CSSProperties;
}

/**
 * Where a focus guard of a maximized card sends focus. The round is the card
 * and its pager, and the list where it stands beside them: a guard reached
 * from inside passes focus on around it, and one reached from a side panel
 * beside it goes to its own near end. The list comes before the card, so
 * forward from the card's end and back from its start both land in the list,
 * and back from the list's start goes to the card's end.
 */
export function focusRoundStop(
  edge: "list" | "head" | "foot",
  { from, layer, list }: { from: unknown; layer: HTMLElement | null; list: HTMLElement | null },
): HTMLElement | null {
  const stack = layer?.querySelector<HTMLElement>(":scope > [data-card-envelope]") ?? null;
  const inside = from instanceof Node && (layer?.contains(from) ?? false);
  const [part, to] =
    edge === "list"
      ? from instanceof Node && list?.contains(from)
        ? [stack, "last"]
        : [list, "first"]
      : list && inside
        ? [list, edge === "head" ? "last" : "first"]
        : [stack, (edge === "head") === inside ? "last" : "first"];
  if (!part) return null;
  return to === "first" ? firstTabbable(part) : lastTabbable(part);
}
