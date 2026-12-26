/**
 * INF-16773's fix 1 (the captain's pick: "the card bundle reaches the card and panel parts only when card code
 * changed"): the iPhone's card and panel hosts bundle about two hundred desktop modules, most of them not card code, so
 * a comment in one used to run every card and panel part. scripts/generate-phone-cards.ts records the repository files
 * each host is built from here, by host file name, and the phone chooser reads them (scripts/affected-phone.ts).
 */
export const HOST_MODULES = "scripts/phone-card-modules.generated.json";

/**
 * Card code: the card runtime, the renderer's cards, frames, panels and design tokens, the frame bridge and the
 * shared modules a card's own face is built from, as INF-16773 measured them. The catalog's words are not here: a
 * changed message reaches the parts whose code calls it (wordsReach).
 */
const CARD_CODE = /^(?:ios\/Infinitary\/CardRuntime\/|src\/renderer\/src\/(?:cards|plugins|design)\/|src\/shared\/(?:plugins|share)\/|src\/shared\/i18n\/(?!messages|translations)|src\/shared\/(?:card[A-Za-z]*|cards|linkify|taskKeys|welcome|tradeoffChart)\.ts$)/;

export const cardCode = (path: string) => CARD_CODE.test(path);

/**
 * What a host's change outside the catalog's words reaches, given the change's edited files (`changed`) and the
 * recorded modules (`modules`, the parsed HOST_MODULES): no part when the change edits modules the host carries and
 * none of them is card code, since a break there shows at the phone release's run of every part. Undefined, which
 * keeps every owner of the host, when the change edits card code the host carries, edits none of the host's modules
 * (so something else, such as a dependency, changed it), or the record does not name the host.
 */
export function hostCodeReach(
  host: string, changed: readonly string[], modules: Readonly<Record<string, readonly string[]>> | undefined,
): [] | undefined {
  const carried = modules?.[host.split("/").at(-1)!];
  if (!carried) return undefined;
  const edited = changed.filter((path) => carried.includes(path));
  return edited.length && !edited.some(cardCode) ? [] : undefined;
}
