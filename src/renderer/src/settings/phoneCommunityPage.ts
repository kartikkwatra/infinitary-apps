import type { AddedItem, AddedPanelView } from "@shared/addedItems";
import { addedFromLine, addedStateLine } from "@shared/addedItemWords";
import * as m from "@shared/i18n/messages.generated";
import type { MineItem } from "@shared/listingShare";
import type { ListedFound, ListedRow } from "@shared/listings";
import type { RunbookView } from "@shared/runbooks";
import { runbookName } from "@shared/runbookWords";
import {
  communityLinks,
  foundHeading,
  joinedFound,
  mineHasPage,
  minePresses,
  mineStandsLine,
  moreWords,
  noSharedItems,
  nothingFound,
  offeredOrders,
  offersKinds,
  type Question,
  type SharedKind,
  sharedKindName,
  staleListWords,
} from "./communityWords";
import { heldWords, orderWords } from "./itemWords";
import { addsWords } from "./listedAddsWords";
import {
  itemPage,
  openOf,
  type PhoneCommunityItem,
  type PhoneCommunityItemInput,
  type PhoneCommunityOpen,
  type PhoneCommunityPictures,
  picturesOf,
} from "./phoneCommunityItem";
import {
  listedStands,
  type PhoneCommunitySaid,
  type PhoneCommunityStands,
  pressError,
  updatePress,
} from "./phoneCommunityRow";

/**
 * Settings → Community on the phone (docs/ios.md, "Community"): Find, Added
 * and Mine behind one switch, worked out of the computer's own answers. The
 * app holds what was asked and answered, sends a press by its `kind`, and
 * draws the page this returns.
 */

export type PhoneCommunitySide = "find" | "added" | "mine";

/**
 * What stands between the phone and one side: `ready`, nothing; `away`, its
 * computer is out of reach; `older`, that computer's Infinitary cannot
 * answer it; `sample`, there is no computer.
 */
export type PhoneCommunityReach = "ready" | "away" | "older" | "sample";

/** `state` stands in the place of a button, and `error` says what is wrong or why its last press came to nothing. */
export type PhoneCommunityRow = PhoneCommunityStands & {
  id: string;
  name: string;
  lines: string[];
  /** How often a shared item was added and what it holds, each on its own. */
  facts?: string[];
  /** A shared panel's; its row is then a tile. */
  pictures?: PhoneCommunityPictures;
  /** The item whose page the row opens; absent on one with none. */
  open?: PhoneCommunityOpen;
};

type Choice = { value: string; label: string };
type Choices = { name: string; choices: Choice[]; value: string };

export type PhoneCommunity = {
  summary: string;
  /** Find, Added and Mine; absent on the sample, which has only the links. */
  sides?: Choices;
  /** The search field, one kind at a time once there is more than fits, and the order of the rows. */
  find?: { label: string; kinds?: Choices; order?: Choices };
  notice?: { text: string; retry?: string };
  /** What a search that found nothing says, in the place of every section. */
  none?: string;
  /** One part per kind, each complete on its own, so the page may place them anywhere. */
  sections: {
    id: SharedKind;
    label: string;
    empty?: string;
    rows: PhoneCommunityRow[];
    /** The rows left out: `alone` shows this kind alone, else its next page follows. */
    more?: { label: string; alone: boolean };
  }[];
  links?: {
    label: string;
    open: string;
    rows: { id: string; title: string; line: string; url: string; name: string }[];
  };
  /** The page of the item opened, over the side it was opened from. */
  item?: PhoneCommunityItem;
};

export type PhoneCommunityInput = {
  side: PhoneCommunitySide;
  /** Find's reach, that of Added and Mine, and that of an item's page, each of which a computer learned to answer on its own. */
  reach: { find: PhoneCommunityReach; own: PhoneCommunityReach; items: PhoneCommunityReach };
  /** Whether the side shown waits for its answer. */
  asking: boolean;
  /** Whether the computer refused a side's last read. */
  failed: { find: boolean; added: boolean; mine: boolean };
  /** What Find is asked now, which the rows trail by one answer. */
  question: Question;
  /** The question last answered and its pages in order, or null when none was. */
  answered: { question: Question; pages: [ListedFound, ...ListedFound[]] } | null;
  runbooks: RunbookView[] | null;
  panels: AddedPanelView[] | null;
  mine: MineItem[] | null;
  /** What each row's last press answered, by the row's id. */
  said: Record<string, PhoneCommunitySaid>;
  /** The item whose page is open, or null while none is. */
  item: PhoneCommunityItemInput | null;
  starred: boolean;
  home: string;
  now: number;
};

const KINDS: SharedKind[] = ["runbook", "panel"];

export function communityPage(input: PhoneCommunityInput): PhoneCommunity {
  const { side } = input;
  const links = {
    label: m.settingsCommunityGroup(),
    open: m.settingsCommunityOpen(),
    rows: communityLinks(input.starred),
  };
  if (input.reach.find === "sample") return { summary: links.label, sections: [], links };
  const drawn =
    side === "find" ? findSide(input) : side === "added" ? addedSide(input) : mineSide(input);
  const sides = {
    find: m.communityTabFind(),
    added: m.settingsAddedPanels(),
    mine: m.communityTabMine(),
  };
  return {
    summary: m.communityShared(),
    sides: {
      name: m.panelSettingsCommunity(),
      choices: Object.entries(sides).map(([value, label]) => ({ value, label })),
      value: side,
    },
    ...drawn,
    ...(side === "find" ? { links } : {}),
    ...(input.item ? { item: openedItem(input, input.item, sides[side]) } : {}),
  };
}

function openedItem(
  { side, answered, runbooks, panels, said, reach, home }: PhoneCommunityInput,
  item: PhoneCommunityItemInput,
  back: string,
): PhoneCommunityItem {
  const { id, kind } = item.opened;
  // Only Find's rows are read again as Find shows; under another side they may be older than the look.
  const listed =
    side === "find"
      ? answered?.pages
          .flatMap((page) => page.rows)
          .find((row) => row.id === id && row.kind === kind)
      : undefined;
  const own = kind === "runbook" ? runbooks : panels;
  const added =
    side === "added" ? own?.map((one) => one.added).find((one) => one?.id === id) : undefined;
  return itemPage(item, { listed, added, reach: reach.items, said: said[id], home, back });
}

type Side = Pick<PhoneCommunity, "find" | "notice" | "none" | "sections">;

function findSide(input: PhoneCommunityInput): Side {
  const { reach, home, question, answered, asking } = input;
  if (reach.find === "older")
    return { notice: { text: m.communityUpdateThere({ computer: home }) }, sections: [] };
  const [first, ...later] = answered?.pages ?? [];
  const found = first && later.reduce(joinedFound, first);
  const never = !found || found.readAt === null;
  const notice =
    reach.find === "away"
      ? {
          text: never
            ? m.communityAwayRead({ computer: home })
            : m.communityAwayAdd({ computer: home }),
        }
      : staleNotice(input);
  const orders = offeredOrders(found);
  const find = {
    label: m.communityFind(),
    ...(offersKinds(found, question)
      ? {
          kinds: {
            name: m.communityWhichKind(),
            choices: [
              { value: "all", label: m.communityAllKinds() },
              ...KINDS.map((kind) => ({ value: kind, label: sharedKindName(kind) })),
            ],
            value: question.kind ?? "all",
          },
        }
      : {}),
    ...(orders.length > 0
      ? {
          order: {
            name: m.communityOrder(),
            choices: orders.map((value) => ({
              value,
              label: orderWords(value, question.words.trim() !== ""),
            })),
            value: question.order ?? "newest",
          },
        }
      : {}),
  };
  const words = answered?.question.words.trim() ?? "";
  const { kind, order } = answered?.question ?? {};
  const searched = words !== "";
  if (searched && found && found.found.runbook + found.found.panel === 0)
    return {
      find,
      ...(notice ? { notice } : {}),
      none: nothingFound({ words, ...(kind ? { kind } : {}) }),
      sections: [],
    };
  const alone = kind !== undefined;
  const sections = (kind ? [kind] : KINDS).flatMap((id) => {
    const total = found?.found[id] ?? 0;
    if (searched && total === 0) return [];
    const rows = found?.rows.filter((row) => row.kind === id) ?? [];
    return [
      {
        id,
        label: foundHeading(id, total, { alone, searched, order }) ?? sharedKindName(id),
        // Out of reach with nothing read, the notice above already says why.
        ...(rows.length === 0 && !(never && reach.find === "away")
          ? { empty: noSharedItems(id, never, asking) }
          : {}),
        rows: rows.map((row) => foundRow(row, input.said[row.id])),
        ...(total > rows.length
          ? { more: { label: moreWords(id, total, rows.length, alone), alone: !alone } }
          : {}),
      },
    ];
  });
  return { find, ...(notice ? { notice } : {}), sections };
}

function foundRow(listed: ListedRow, said: PhoneCommunitySaid | undefined): PhoneCommunityRow {
  const { id, kind, name, author, version, description, adds } = listed;
  const facts = [...(adds ? [addsWords(adds)] : []), ...heldWords(listed)];
  return {
    id,
    name,
    lines: [m.communityBy({ author, version }), description],
    ...(facts.length > 0 ? { facts } : {}),
    ...(kind === "panel" ? { pictures: picturesOf(listed) } : {}),
    open: openOf(listed),
    ...listedStands(listed, said),
  };
}

function addedSide(input: PhoneCommunityInput): Side {
  const { failed, runbooks, panels, said, asking } = input;
  const notice = ownNotice(
    input,
    runbooks !== null && panels !== null,
    failed.added ? m.communityNotRead() : null,
  );
  const books = runbooks?.flatMap((book) =>
    book.added
      ? [
          {
            title: runbookName(book),
            added: book.added,
            policyBlocked: book.policyBlocked === true,
            error: book.error,
          },
        ]
      : [],
  );
  const row = (
    item: SharedKind,
    title: string,
    added: AddedItem,
    policyBlocked: boolean,
    error?: string,
  ): PhoneCommunityRow => {
    const id = `added-${item}-${added.id}`;
    const line = addedStateLine(added);
    const wrong = error ?? (added.stopped ? line : undefined);
    return {
      id,
      name: title,
      lines: [addedFromLine(added), ...(line && !added.stopped ? [line] : [])],
      ...(policyBlocked ? { state: m.settingsPolicyBlocked() } : {}),
      ...(wrong ? { error: wrong } : {}),
      // Only an item added by its listing has a page.
      ...(added.commit === undefined
        ? {}
        : { open: { id: added.id, kind: item, name: title, author: added.author } }),
      ...pressError(said[id]),
      presses: [
        ...(added.stopped
          ? [
              {
                kind: "turn-on" as const,
                id: added.id,
                item,
                label: m.settingsAddedTurnOn(),
                name: m.settingsAddedTurnOnNamed({ name: title }),
              },
            ]
          : added.update !== undefined
            ? [updatePress(added.id, item, title, added.update)]
            : []),
        {
          kind: "remove",
          id: added.id,
          item,
          label: m.settingsRunbooksRemoveConfirm(),
          name: m.settingsRunbooksRemoveNamed({ name: title }),
          ask: {
            question:
              item === "runbook"
                ? m.settingsRunbooksRemoveAsk({ name: title })
                : m.settingsAddedPanelRemoveAsk({ name: title }),
            confirm: m.settingsRunbooksRemoveConfirm(),
            keep: m.settingsRunbooksRemoveKeep(),
          },
        },
      ],
    };
  };
  return {
    ...notice,
    sections: ownSections(input.reach.own, asking && !failed.added, {
      runbook: books?.map((one) =>
        row("runbook", one.title, one.added, one.policyBlocked, one.error),
      ),
      panel: panels?.map((one) => row("panel", one.title, one.added, one.policyBlocked === true)),
      none: { runbook: m.communityAddedNoRunbooks(), panel: m.communityAddedNoPanels() },
    }),
  };
}

function mineSide(input: PhoneCommunityInput): Side {
  const { mine, failed, said, asking } = input;
  const rows = (kind: SharedKind) =>
    mine
      ?.filter((one) => one.kind === kind)
      .map((item): PhoneCommunityRow => {
        const id = `mine-${kind}-${item.id}`;
        return {
          id,
          name: item.name,
          lines: [mineStandsLine(item)],
          ...(mineHasPage(item) ? { open: { id: item.id, kind, name: item.name } } : {}),
          ...pressError(said[id]),
          presses: minePresses(item).map(({ ask, label, name }) => ({
            kind: ask,
            id: item.id,
            item: kind,
            label,
            name,
          })),
        };
      });
  return {
    ...ownNotice(input, mine !== null, failed.mine ? m.communityMineFailed() : null),
    sections: ownSections(input.reach.own, asking && !failed.mine, {
      runbook: rows("runbook"),
      panel: rows("panel"),
      none: { runbook: m.communityMineNoRunbooks(), panel: m.communityMineNoPanels() },
    }),
  };
}

/** Why Added or Mine shows no rows or older ones; `failed` says a read came to nothing. */
function ownNotice(
  input: PhoneCommunityInput,
  read: boolean,
  failed: string | null,
): Pick<Side, "notice"> {
  const computer = input.home;
  if (input.reach.own === "older")
    return { notice: { text: m.communityTabsUpdateThere({ computer }) } };
  if (input.reach.own === "away")
    return {
      notice: {
        text: read ? m.communityAwayChange({ computer }) : m.communityAwayOwn({ computer }),
      },
    };
  if (failed !== null) return { notice: { text: failed, retry: m.communityTryAgain() } };
  // How a made item stands is read from the public list, so Mine says when that is an old one.
  const notice = input.side === "mine" ? staleNotice(input) : null;
  return notice ? { notice } : {};
}

/** Both kinds of Added or Mine; none before they are read, and none of a computer that cannot answer. */
function ownSections(
  reach: PhoneCommunityReach,
  asking: boolean,
  own: Record<SharedKind, PhoneCommunityRow[] | undefined> & { none: Record<SharedKind, string> },
): PhoneCommunity["sections"] {
  if (reach === "older") return [];
  return KINDS.flatMap((id) => {
    const rows = own[id];
    if (!rows)
      return asking
        ? [{ id, label: sharedKindName(id), empty: m.communityReading(), rows: [] }]
        : [];
    return [
      {
        id,
        label: sharedKindName(id),
        ...(rows.length === 0 ? { empty: own.none[id] } : {}),
        rows,
      },
    ];
  });
}

/** Why the public list is not the newest one, with Try again. */
function staleNotice({
  answered,
  failed,
  now,
}: PhoneCommunityInput): NonNullable<PhoneCommunity["notice"]> | null {
  const last = answered?.pages.at(-1);
  const text = staleListWords(
    failed.find ? "out-of-reach" : last?.state,
    last?.readAt ?? null,
    now,
  );
  return text === null ? null : { text, retry: m.communityTryAgain() };
}
