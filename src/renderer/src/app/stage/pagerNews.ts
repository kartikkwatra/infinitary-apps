import { type CardPresentation, cardPresentation } from "@shared/cards";
import { useFocusMode } from "../focusMode";
import type { StackEntry } from "../stack";
import { useShellStore } from "../store";

/** What the pager under the card says of cards not seen yet (docs/project-focus.md, "Focus mode"). */
export function usePagerNews(
  shown: readonly StackEntry[],
  index: number,
): { newKinds: CardPresentation[]; quiet: boolean; unpaged: boolean } {
  const unread = useShellStore((s) => s.unreadCardIds);
  const asked = useShellStore((s) => s.focusAskedCardIds);
  // Focus mode quiets the pager only while its column or line can be drawn.
  const lineHidden = useShellStore((s) => s.focusLineHidden);
  const quiet = useFocusMode().on && !lineHidden;
  return {
    newKinds: shown.filter((entry) => unread.includes(entry.id)).map(cardPresentation),
    quiet,
    // Nothing is added under the card being read for cards the focus column names.
    unpaged: quiet && shown.every((entry, at) => at === index || asked.includes(entry.id)),
  };
}
