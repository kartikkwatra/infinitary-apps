import { type CardCornerWords, cardCornerOf } from "@shared/cardLeave";
import { endedAsideCornerOf } from "@shared/endedCard";
import { endedUnsent } from "../cardDrafts";
import { isHeldEntry, type StackEntry } from "../stack";
import { useShellStore } from "../store";

/** The corner of the entry on the stage: an ended card's minus follows what is still unsent on it. */
export function useEntryCorner(entry: StackEntry | undefined): CardCornerWords {
  const unsent = useShellStore((s) =>
    entry && !isHeldEntry(entry) ? endedUnsent(s, entry) : false,
  );
  if (!entry) return cardCornerOf("note");
  if (isHeldEntry(entry)) return cardCornerOf(entry.recordTaskId ? "record" : "window-panel");
  return unsent ? endedAsideCornerOf() : (entry.corner ?? cardCornerOf("note"));
}
