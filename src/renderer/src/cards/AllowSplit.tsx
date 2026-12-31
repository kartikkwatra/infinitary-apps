import { ALLOW_KINDS, type AllowMenu, allowButtonWords, lastsUntilEnded } from "@shared/allowMenu";
import * as m from "@shared/i18n/messages.generated";
import { wordSaid } from "@shared/i18n/said";
import { useShellStore } from "../app/store";
import type { CascadeItem } from "../design/core/MenuCascade";
import { MenuSplit, type SplitHalf } from "./MenuSplit";

/**
 * The menu's rows, narrowest yes first and those that last until the person
 * ends them set apart. A yes the card would offer but for a setting, a policy
 * or this computer stays in its place, dim, with why.
 */
export function allowMenuItems(menu: AllowMenu, pick: (action: AllowMenu["drawn"]) => void) {
  const rows = [
    ...menu.offered.map((action) => ({ kind: action.yes.kind, action, dim: undefined })),
    ...menu.without.map((dim) => ({ kind: dim.kind, action: undefined, dim })),
  ].sort((a, b) => ALLOW_KINDS.indexOf(a.kind) - ALLOW_KINDS.indexOf(b.kind));
  const items: CascadeItem[] = [];
  rows.forEach(({ kind, action, dim }, at) => {
    const before = rows[at - 1];
    if (before && lastsUntilEnded(kind) && !lastsUntilEnded(before.kind))
      items.push({ separator: true });
    if (dim)
      items.push({
        id: kind,
        label: wordSaid(dim.row) ?? kind,
        detail: wordSaid(dim.why),
        disabled: true,
      });
    else
      items.push({
        id: kind,
        label: wordSaid(action.yes.row) ?? action.label,
        detail: wordSaid(action.yes.detail),
        chosen: action.id === menu.drawn.id,
        onSelect: () => pick(action),
      });
  });
  return items;
}

/**
 * A host card's yeses as one Allow button (primitives/cards-and-consent.md,
 * "One Allow button with a menu"): the words name the yes a press gives, the
 * menu picks another, and a pick holds on this card only, in the draft every
 * window shares.
 */
export function AllowSplit({
  cardId,
  menu,
  busy,
  children,
}: {
  cardId: string;
  menu: AllowMenu;
  busy: boolean;
  children: SplitHalf;
}) {
  const setPick = useShellStore((s) => s.setAllowPick);
  const picked = menu.drawn.id !== menu.usual.id;
  const usual = allowButtonWords(menu.usual);
  const button = allowButtonWords(menu.drawn);
  return (
    <MenuSplit
      mark="allow"
      variant="primary"
      busy={busy}
      words={button}
      chevronLabel={
        picked ? m.allowMenuChevronPicked({ button, usual }) : m.allowMenuChevron({ button })
      }
      menuLabel={m.allowMenuHead()}
      items={allowMenuItems(menu, (action) =>
        setPick(cardId, action.id === menu.usual.id ? null : action.yes.kind),
      )}
      picked={picked}
      onClear={() => setPick(cardId, null)}
    >
      {children}
    </MenuSplit>
  );
}
