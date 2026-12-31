import type { AddedItem } from "@shared/addedItems";
import { addedStateLine } from "@shared/addedItemWords";
import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type ListedLook,
  type ListedPicture,
  type ListedRow,
  listedFilesPage,
} from "@shared/listings";
import { listingReportPage } from "@shared/releaseTracking";
import { runbookName } from "@shared/runbookWords";
import { refusalWords, type SharedKind } from "./communityWords";
import { crewReachWords } from "./crewReachWords";
import {
  MORE_SHOWN,
  otherFilesLine,
  reachFacts,
  runsLine,
  VERSIONS_SHOWN,
  versionLine,
} from "./itemWords";
import { addsWords } from "./listedAddsWords";
import {
  listedStands,
  type PhoneCommunitySaid,
  type PhoneCommunityStands,
} from "./phoneCommunityRow";

/**
 * A shared item's own page on the phone (docs/ios.md, "Community"): the
 * window's page (./CommunityItem.tsx) as parts the app draws in its own style.
 * The app reads the item's look from the first mate's computer, and holds which
 * parts a press opened whole.
 */

/** What the row that opened the page knew, which the app keeps and gives back. */
export type PhoneCommunityOpen = { id: string; kind: SharedKind; name: string; author?: string };

/** A shared panel's pictures by theme, or none, when its name stands in their place. */
export type PhoneCommunityPictures = {
  /** What a screen reader hears of a picture. */
  alt: string;
  themes: ListedPicture[];
};

/** A line that opens: the text of `file` among the look's files, or another item. */
export type PhoneCommunityDoor = {
  id: string;
  name: string;
  line?: string;
  file?: string;
  open?: PhoneCommunityOpen;
};

/** What opens the rest of a list: the first `shown` of it stand before the press that `label` names. */
export type PhoneCommunityRest = { shown: number; label: string };

export type PhoneCommunityFact = {
  id: string;
  term: string;
  lines?: string[];
  doors?: PhoneCommunityDoor[];
  link?: { label: string; url: string };
  rest?: PhoneCommunityRest;
};

export type PhoneCommunityItem = PhoneCommunityOpen &
  PhoneCommunityStands & {
    by?: string;
    line?: string;
    adds?: string;
    /** A panel's alone, with what says whose data its picture shows. */
    pictures?: PhoneCommunityPictures & { caption: string };
    /** What stands in the place of what is in it, or says why nothing can be changed. */
    notice?: { text: string; retry?: string };
    parts: { id: "inside" | "about"; label: string; facts: PhoneCommunityFact[]; note?: string }[];
    /** On every page, whatever the computer answers: the app stores ask for it on content from other people. */
    report: { label: string; name: string; url: string };
    more?: { label: string; doors: PhoneCommunityDoor[]; rest?: PhoneCommunityRest };
    /** The side the page was opened from, which Back names. */
    back: string;
  };

/** What stands between the phone and an item's page, as `PhoneCommunityReach` has it for a side. */
type Reach = "ready" | "away" | "older" | "sample";

export type PhoneCommunityItemInput = {
  opened: PhoneCommunityOpen;
  /** What the computer answered of it, or null until it has. */
  look: ListedLook | null;
};

export const openOf = ({ id, kind, name, author }: ListedRow): PhoneCommunityOpen => ({
  id,
  kind,
  name,
  author,
});

export const picturesOf = ({ name, pictures }: ListedRow): PhoneCommunityPictures => ({
  alt: m.communityPictureOf({ name }),
  themes: pictures ?? [],
});

const rest = (all: number, shown: number, label: string) =>
  all > shown ? { rest: { shown, label } } : {};

export function itemPage(
  { opened, look }: PhoneCommunityItemInput,
  {
    listed,
    added,
    reach,
    said,
    home,
    back,
  }: {
    /** The item's row among those Find drew last. */
    listed: ListedRow | undefined;
    /** The item as this computer holds it, when the page was opened from Added. */
    added: AddedItem | undefined;
    reach: Reach;
    said: PhoneCommunitySaid | undefined;
    home: string;
    back: string;
  },
): PhoneCommunityItem {
  const about = look?.about;
  const row = about?.row ?? listed;
  const blocked = (listed ?? row)?.blocked === true;
  const shown: ListedLook | null = blocked ? { state: "refused", why: "blocked" } : look;
  const gone = shown?.state === "refused" && ["withdrawn", "unlisted"].includes(shown.why);
  const author = row?.author ?? opened.author;
  const name = row?.name ?? opened.name;
  const facts = shown && !gone ? insideFacts(shown) : [];
  return {
    ...{ ...opened, name },
    ...(author === undefined ? {} : { by: m.communityByAuthor({ author }) }),
    ...(row ? { line: row.description } : {}),
    ...(row?.adds ? { adds: addsWords(row.adds) } : {}),
    // Find's row hears how the item stands before a look answers again.
    ...(row && !gone
      ? listedStands({ ...row, ...(listed && standing(listed)) }, said)
      : { presses: [] }),
    ...(row?.kind === "panel" && !gone
      ? { pictures: { ...picturesOf(row), caption: m.communityPictureMadeUp() } }
      : {}),
    ...notice({ shown, gone, reach, home, added }),
    parts: [
      ...(shown && facts.length > 0
        ? [
            {
              id: "inside" as const,
              label: m.communityInside(),
              facts,
              ...(shown.state === "runbook"
                ? { note: runsLine(shown.inside?.panels.length ?? 0, home) }
                : {}),
            },
          ]
        : []),
      ...(row
        ? [
            {
              id: "about" as const,
              label: m.communityAbout(),
              facts: aboutFacts(row, about?.versions ?? []),
            },
          ]
        : []),
    ],
    report: {
      label: m.communityReport(),
      name: m.communityReportNamed({ name }),
      url: listingReportPage(opened.id, row?.version ?? added?.version),
    },
    ...(about && about.more.length > 0
      ? {
          more: {
            label: m.communityMoreBy({ author: about.row.author }),
            doors: about.more.map((one) => ({
              id: one.id,
              name: one.name,
              line: one.description,
              open: openOf(one),
            })),
            ...rest(
              about.more.length,
              MORE_SHOWN,
              m.communityShowAllCount({ count: about.more.length }),
            ),
          },
        }
      : {}),
    back,
  };
}

const standing = ({ added, blocked, mine, update }: ListedRow) => ({
  added,
  blocked,
  mine,
  update,
});

/** What says why nothing stands under it, or that it cannot be changed now; nothing while all of it is here. */
function notice({
  shown,
  gone,
  reach,
  home: computer,
  added,
}: {
  shown: ListedLook | null;
  gone: boolean;
  reach: Reach;
  home: string;
  added: AddedItem | undefined;
}): Pick<PhoneCommunityItem, "notice"> {
  if (shown?.state === "refused" && shown.why === "blocked")
    return { notice: { text: refusalWords(shown.why) } };
  if (reach === "older") return { notice: { text: m.communityItemUpdateThere({ computer }) } };
  if (reach === "away")
    return {
      notice: {
        text:
          shown && shown.state !== "refused"
            ? m.communityAwayChange({ computer })
            : m.communityAwayRead({ computer }),
      },
    };
  if (shown === null) return { notice: { text: m.communityReadingFiles() } };
  if (shown.state !== "refused") return {};
  return {
    notice: {
      text: (gone && added?.withdrawn && addedStateLine(added)) || refusalWords(shown.why),
      ...(gone ? {} : { retry: m.communityTryAgain() }),
    },
  };
}

function insideFacts(look: ListedLook): PhoneCommunityFact[] {
  if (look.state === "refused") return [];
  if (look.state === "panel")
    return reachFacts(look.reach).map(({ id, term, lines }) => ({
      id,
      term,
      lines: lines.map(({ name, text }) => (name === undefined ? text : `${name}: ${text}`)),
    }));
  const { files, inside } = look;
  const door = (file: string): PhoneCommunityDoor => ({ id: file, name: file, file });
  const others = otherFilesLine(files);
  return [
    ...(inside?.guide === undefined
      ? []
      : [{ id: "guide", term: m.communityGuideWhen(), lines: [inside.guide] }]),
    ...(inside?.crew
      ? [
          {
            id: "crew",
            term: m.communityCrewWho(),
            lines: crewReachWords(inside.crew, inside.skills.length > 0).map((line) =>
              formatList(line),
            ),
          },
        ]
      : []),
    ...(inside && inside.skills.length > 0
      ? [
          {
            id: "skills",
            term: m.communitySkillCount({ count: inside.skills.length }),
            doors: inside.skills.map(({ name, file, line }) => ({
              id: file,
              name,
              file,
              ...(line === undefined ? {} : { line }),
            })),
          },
        ]
      : []),
    ...(inside && inside.parts.length > 0
      ? [
          {
            id: "parts",
            term: m.communityPartCount({ count: inside.parts.length }),
            doors: inside.parts.map(door),
          },
        ]
      : []),
    ...(inside && inside.panels.length > 0
      ? [
          {
            id: "panels",
            term: m.communityPanelCount({ count: inside.panels.length }),
            lines: [formatList(inside.panels)],
          },
        ]
      : []),
    ...(inside?.turnsOff
      ? [
          {
            id: "turns-off",
            term: m.cardConsentTurnsOff(),
            lines: [runbookName({ ...inside.turnsOff, source: "builtin" })],
          },
        ]
      : []),
    {
      id: "files",
      term: m.communityAllFiles(),
      doors: files.filter((file) => file.text !== undefined).map((file) => door(file.name)),
      ...(others ? { lines: [others] } : {}),
      // An older computer names nothing else of what is in it, so its files stand open.
      ...(inside
        ? { rest: { shown: 0, label: m.communityFileCount({ count: files.length }) } }
        : {}),
    },
  ];
}

function aboutFacts(
  row: ListedRow,
  versions: Parameters<typeof versionLine>[0][],
): PhoneCommunityFact[] {
  return [
    ...(row.adds && row.adds.month > 0
      ? [
          {
            id: "adds",
            term: m.communityAdds(),
            lines: [
              m.communityAddsMonth({
                total: formatNumber(row.adds.total),
                month: formatNumber(row.adds.month),
              }),
            ],
          },
        ]
      : []),
    {
      id: "versions",
      term: m.communityVersions({ count: versions.length || 1 }),
      lines:
        versions.length === 0
          ? [row.version]
          : versions.map((one) =>
              one.note ? `${versionLine(one)}\n${one.note}` : versionLine(one),
            ),
      ...rest(
        versions.length,
        VERSIONS_SHOWN,
        m.communityShowAllVersions({ count: versions.length }),
      ),
    },
    { id: "license", term: m.communityLicense(), lines: [row.license] },
    {
      id: "repository",
      term: m.communityRepository(),
      link: {
        label: row.repository.replace("https://", ""),
        url: listedFilesPage(row.repository, row.commit, row.folder),
      },
    },
  ];
}
