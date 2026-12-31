import type { AddedItem } from "@shared/addedItems";
import { updateAdded } from "./AddedItemRow";
import { rowAt, type SettingDraw } from "./settingSave";
import type { useSettingSave } from "./useSettingSave";

/** A row that may stand for something added from elsewhere: a runbook's, or an added panel's. */
type Row = { id?: string; added?: AddedItem | undefined };

/** What a row of something added from elsewhere can be asked, each said on the item's row. */
export type AddedPresses = ReturnType<typeof addedPresses>;

/**
 * The presses on what was added from elsewhere, over the saved list that
 * shows it: Settings' own pages and Community's Added draw them alike.
 */
export function addedPresses<R extends Row>(
  saved: Pick<ReturnType<typeof useSettingSave<R[]>>, "save" | "send" | "errors" | "working">,
  removal: (id: string) => Promise<R[]>,
) {
  const of = (id: string) => (row: R) => (row.added?.id ?? row.id) === id;
  const on =
    (id: string): SettingDraw<R[]> =>
    (rows) =>
      rows.map((row) =>
        row.added && of(id)(row) ? { ...row, added: { ...row.added, stopped: undefined } } : row,
      );
  return {
    remove: (id: string) =>
      saved.save(
        () => removal(id),
        (rows) => rows.filter((row) => !of(id)(row)),
        rowAt(id, "remove"),
      ),
    turnOn: (id: string) =>
      saved.send(() => window.infinitary.settings.turnAddedOn(id), on(id), rowAt(id, "turn-on")),
    // Whether the newest version goes in or puts its card up is the home's to say.
    update: (id: string) => saved.send(() => updateAdded(id), undefined, rowAt(id, "update")),
    updating: (id: string) => saved.working?.includes(rowAt(id, "update")) === true,
    error: (id: string) => saved.errors?.[id],
  };
}
