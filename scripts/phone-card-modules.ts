/**
 * INF-16773's fix 1 (the captain's pick: "the card bundle reaches the card and panel parts only when card code
 * changed"): the iPhone's card and panel hosts bundle desktop modules, and a comment in one that was not card code
 * used to run every card and panel part. scripts/generate-phone-cards.ts records the repository files
 * each host and the catalog file are built from here, by file name, and the phone chooser reads them
 * (scripts/affected-phone.ts).
 */
export const HOST_MODULES = "scripts/phone-card-modules.generated.json";

/**
 * The catalog file each phone app keeps beside its hosts: the whole catalog and the language state, which every page
 * running a host loads first, under this global, so the hosts carry none of the catalog (INF-16784's part 2).
 */
export const PHONE_CARD_CATALOG = "CardCatalog.generated.js";
export const PHONE_CARD_CATALOG_GLOBAL = "PhoneCardCatalog";

/**
 * The hosts beside a catalog file, by path, whose own code calls the catalog's messages: every file the record
 * (`modules`, the parsed HOST_MODULES) names but the catalog file, as `read` gives it. Empty with no record or any host
 * unread, so a chooser places no catalog change rather than dropping an unread host's parts.
 */
export function catalogHosts(
  catalog: string, modules: Readonly<Record<string, readonly string[]>> | undefined, read: (path: string) => string | undefined,
): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const name of Object.keys(modules ?? {})) {
    if (name === PHONE_CARD_CATALOG) continue;
    const path = `${catalog.slice(0, catalog.lastIndexOf("/"))}/${name}`;
    const text = read(path);
    if (text === undefined) return new Map();
    hosts.set(path, text);
  }
  return hosts;
}

/**
 * Card code: what a card or panel page runs. The phone's hosts carry nothing else: scripts/generate-phone-cards.ts
 * refuses a host module outside this list, naming how the host reaches it (`strayModules`), and the phone chooser reads
 * a host's change by the same list (`hostCodeReach`). A file of `src/shared` outside the folders is named one by one,
 * since a neighbor holding schemas brings its whole import chain: a bundler cannot prove a `z.object(...)` unused.
 */
const CARD_CODE_FOLDERS = [
  "ios/Infinitary/CardRuntime/", "src/renderer/src/cards/", "src/renderer/src/plugins/", "src/renderer/src/design/",
  "src/renderer/src/capture/",
  "src/shared/plugins/", "src/shared/share/", "src/shared/i18n/",
];
/** The catalog's words, which reach the parts whose code calls a changed message (wordsReach). */
const CATALOG_WORDS = /^src\/shared\/i18n\/(?:messages|translations)/;
const CARD_CODE_FILES: ReadonlySet<string> = new Set([
  // A card's face, its answers and its thread.
  "cardActionEffects.ts", "cardAnswers.ts", "cardBodyMarkup.ts", "cardBodyShape.ts", "cardHeadings.ts", "cardLeave.ts",
  "cardLibraryRead.ts", "cardLinkInput.ts", "cardNoteTargets.ts", "cardNotes.ts", "cardParts.ts", "cardPictures.ts", "cardSectionName.ts",
  "cardStanding.ts", "codeNames.ts", "linkify.ts", "refusalList.ts", "settleFacts.ts", "taskKeys.ts", "tradeoffChart.ts",
  "welcome.ts", "wordingMarks.ts", "writtenCodes.ts",
  // Finding one of a card's sections, and a phrase in it, to bring it into view.
  "cardBodySections.ts", "cardFind.ts", "cardSectionView.ts", "cardWords.ts", "searchText.ts", "textCut.ts",
  // The app parts and looks a page draws.
  "appParts.generated.json", "appParts.ts", "browserFrames.ts", "colorThemes.ts", "csp.ts", "designTokens.ts", "durationWords.ts",
  "factGap.ts", "keyFormats.ts", "keyboardOffer.ts", "scrollBars.ts", "themeLook.ts",
  // The reads a page may ask for: the catalog's entries and the schemas the bridge checks them with.
  "firstmateSession.ts", "knowledgeReadArgs.ts", "panelQuota.ts", "panelResources.ts", "panelSettingNames.ts",
  "personal/contracts.ts", "personal/keptFiles.ts", "personal/panelReadNames.ts", "personal/storeRequest.ts", "reads.ts",
  "screenPatterns.ts", "settingsShow.ts", "sql.ts", "taskLifecycleOps.ts", "transcriptTail.ts", "usageReadArgs.ts",
  // How a page keeps the board and the feed current, and words their rows.
  "batchMoves.ts", "boardDelta.ts", "feedLine.ts", "feedRule.ts", "limitBand.ts", "recordBarRule.ts", "sentRun.ts",
  "stepWaits.ts", "taskEventKinds.ts", "taskMoves.ts", "taskPresentation.ts", "taskWaiting.ts", "workPostureWords.ts",
].map((name) => `src/shared/${name}`).concat(
  // The microphone a card's capture opens, and the level its row draws.
  "src/renderer/src/voice/microphone.ts", "src/renderer/src/voice/callLevels.ts",
));

export const cardCode = (path: string) =>
  CARD_CODE_FILES.has(path) || (CARD_CODE_FOLDERS.some((folder) => path.startsWith(folder)) && !CATALOG_WORDS.test(path));

/**
 * One refusal for each place a host brings in modules that are not card code: the first such module on the way, the
 * shortest import chain from the host's `entry` to it, and how many more come in behind it. `carried` is every module
 * the bundle holds and `imports` what each module imports, all by repository path.
 */
export function strayModules(
  entry: string, carried: readonly string[], imports: ReadonlyMap<string, readonly string[]>,
): string[] {
  const from = new Map<string, string | undefined>([[entry, undefined]]);
  // The entry first, then breadth first: the map grows while it is read.
  for (const path of from.keys())
    for (const next of imports.get(path) ?? []) if (!from.has(next)) from.set(next, path);
  const strays = new Set(carried.filter((path) => !cardCode(path)));
  const behind = new Map<string, { chain: string[]; more: number }>();
  for (const stray of strays) {
    const chain: string[] = [];
    for (let path: string | undefined = stray; path !== undefined; path = from.get(path)) chain.unshift(path);
    const first = chain.findIndex((path) => strays.has(path));
    const known = behind.get(chain[first]!);
    if (known) known.more += 1;
    else behind.set(chain[first]!, { chain: chain.slice(0, first + 1), more: 0 });
  }
  return [...behind].map(([path, { chain, more }]) =>
    `${path}: the phone's card bundles carry only card code, and this is not: ${chain.join(" -> ")}`
    + `${more ? ` (${more} more behind it)` : ""}. Move what the page needs into a module of its own, or name this file in `
    + "scripts/phone-card-modules.ts if a card or panel page runs it.");
}

/**
 * What a host's change outside the catalog's words reaches, given the change's edited files (`changed`) and the
 * recorded modules (`modules`, the parsed HOST_MODULES): no part when the change edits modules the host carries and
 * none of them is card code, which only a record older than the check on the hosts can hold. Undefined, which keeps
 * every owner of the host, when the change edits card code the host carries, edits none of the host's modules (so
 * something else, such as a dependency, changed it), or the record does not name the host.
 */
export function hostCodeReach(
  host: string, changed: readonly string[], modules: Readonly<Record<string, readonly string[]>> | undefined,
): [] | undefined {
  const carried = modules?.[host.split("/").at(-1)!];
  if (!carried) return undefined;
  const edited = changed.filter((path) => carried.includes(path));
  return edited.length && !edited.some(cardCode) ? [] : undefined;
}
