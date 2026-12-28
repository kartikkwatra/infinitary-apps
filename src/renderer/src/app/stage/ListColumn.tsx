import type { Ref } from "react";
import { useShellStore } from "../store";
import { CardList, type CardListProps } from "./CardList";
import { COLUMN_ATTRIBUTE } from "./columnFocus";
import { listColumnStyle } from "./listBesideMaximized";
import { type ColumnPlace, LIST_COLUMN } from "./viewColumns";

export type ListColumnProps = {
  ref: Ref<HTMLDivElement>;
  list: Omit<CardListProps, "width" | "resting" | "column" | "tall" | "onOpen">;
  place: ColumnPlace | undefined;
  maximized: { top: string; left: number | undefined; maxHeight: string };
  onPick: ((entryId: string | null) => void) | undefined;
};

/**
 * The card list in a column of its own (docs/renderer.md, "Side-by-side
 * views"): among the side-by-side columns at `place`, or beside a maximized
 * card, where `onPick` hears each entry a row brings forward so that it opens
 * maximized too.
 */
export function ListColumn({ ref, list, place, maximized, onPick }: ListColumnProps) {
  const focusColumn = useShellStore((s) => s.focusColumn);
  // A lit row's card shows beside the list at once; opening it puts the
  // keyboard in the card's column.
  const light = (row: number) => {
    onPick?.(list.entries[row]?.id ?? null);
    list.onLight(row);
  };
  return (
    <div
      ref={ref}
      data-window-region="column"
      {...{ [COLUMN_ATTRIBUTE]: "list" }}
      tabIndex={-1}
      style={listColumnStyle(place, maximized)}
    >
      <CardList
        {...list}
        width={LIST_COLUMN}
        resting={false}
        column
        tall={onPick !== undefined}
        onLight={light}
        onOpen={(row) => {
          light(row);
          focusColumn("stack");
        }}
        onBringBack={(card) => {
          onPick?.(card.id);
          list.onBringBack(card);
        }}
      />
    </div>
  );
}
