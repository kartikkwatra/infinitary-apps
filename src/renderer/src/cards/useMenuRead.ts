import { useEffect, useRef, useState } from "react";
import { type MenuAnswers, type MenuKind, type MenuView, menuDrawing } from "../app/menuReads";
import { useShellStore } from "../app/store";

/**
 * A menu whose rows the first mate's computer lists: it opens on the rows it
 * last had for its stack entry and reads them again behind them. `about` is
 * what the rows hold for, such as the picked computer: rows read about
 * something else are never `view.read`, and once the menu has been opened a
 * new `about` is read as it is picked, before the next opening. Hand
 * `onOpen` and `onPointed` to the menu.
 */
export function useMenuRead<K extends MenuKind>(
  { entry, kind, about }: { entry: string; kind: K; about: string },
  /** Undefined where this window's app cannot ask. */
  send: () => Promise<MenuAnswers[K]> | undefined,
): { view: MenuView<MenuAnswers[K]>; onOpen: () => void; onPointed: () => void } {
  const readings = useShellStore((s) => s.menuReads[entry]?.[kind]);
  const askMenu = useShellStore((s) => s.askMenu);
  const [drawing] = useState(() => menuDrawing<MenuAnswers[K]>());
  const view = drawing.draw(readings, about);

  const ask = () => askMenu({ entry, kind, about }, send);
  const unasked = readings !== undefined && readings[about] === undefined;
  const askNew = useRef(ask);
  askNew.current = ask;
  useEffect(() => {
    if (unasked) askNew.current();
  }, [unasked]);

  return {
    view,
    onOpen: () => {
      drawing.opened();
      ask();
    },
    onPointed: drawing.pointed,
  };
}
