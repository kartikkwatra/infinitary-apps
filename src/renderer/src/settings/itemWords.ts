import { fileSizeWords } from "@shared/attachments";
import { formatLanguageDate, formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { said, wordSaid, wordSentence } from "@shared/i18n/said";
import type { ListedAbout, ListedLook, ListedOrder, ListedRow } from "@shared/listings";
import { isPanelChange, panelChangeLabel } from "@shared/panelChanges";
import { readsSaid } from "@shared/vocabulary";

/**
 * What a shared item's page says and how much of it shows at first, for the
 * window (./CommunityItem.tsx) and the phone (./phoneCommunityItem.ts) alike.
 */

/** How many past versions, and how many of the author's other items, show before a press asks for all. */
export const VERSIONS_SHOWN = 4;
export const MORE_SHOWN = 6;

/** An order's name; Best match takes Newest's place while words are typed. */
export function orderWords(order: ListedOrder, searched: boolean): string {
  if (order === "added") return m.communityOrderAdded();
  if (order === "updated") return m.communityOrderUpdated();
  return searched ? m.communityOrderBest() : m.communityOrderNewest();
}

/** What a runbook holds, a kind it has none of left out. */
export function heldWords({ holds }: Pick<ListedRow, "holds">): string[] {
  return [
    ...(holds?.skills ? [m.communitySkillCount({ count: holds.skills })] : []),
    ...(holds?.cardParts ? [m.communityPartCount({ count: holds.cardParts })] : []),
    ...(holds?.panels ? [m.communityPanelCount({ count: holds.panels })] : []),
  ];
}

/** `name` is an integration's own, drawn apart so its direction never turns the line's. */
export type ReachLine = { name?: string; text: string };
export type ReachFact = {
  id: "reads" | "uses" | "moves" | "changes" | "keeps";
  term: string;
  lines: ReachLine[];
};

/** What a panel reaches, in the words its consent card uses. */
export function reachFacts(reach: Extract<ListedLook, { state: "panel" }>["reach"]): ReachFact[] {
  const reads = readsSaid(reach.reads, reach.views);
  const changes = reach.actions.filter(isPanelChange);
  const nothing = [{ text: m.communityNothing() }];
  return [
    {
      id: "reads",
      term: m.cardConsentReads(),
      lines: [{ text: (reads && wordSentence([reads])) ?? m.cardConsentNothingOfYours() }],
    },
    {
      id: "uses",
      term: m.cardConsentUses(),
      lines:
        reach.integrations.length === 0
          ? nothing
          : reach.integrations.map((use) => ({
              name: use.integration,
              text: `${formatList([...(use.actions ?? []), ...(use.events ?? [])])}. ${m.cardConsentUsesWhy({ why: use.why })}`,
            })),
    },
    ...(reach.moves
      ? [
          {
            id: "moves" as const,
            term: m.cardConsentMoves(),
            lines: [{ text: m.cardConsentMovesValue() }],
          },
        ]
      : []),
    ...(changes.length > 0 || !reach.moves
      ? [
          {
            id: "changes" as const,
            term: m.cardConsentChanges(),
            lines:
              changes.length === 0
                ? nothing
                : [
                    {
                      text: formatList(
                        changes.map((name) => wordSaid(said(panelChangeLabel(name))) ?? name),
                      ),
                    },
                  ],
          },
        ]
      : []),
    {
      id: "keeps",
      term: m.cardConsentKeeps(),
      lines: [
        {
          text:
            reach.storageBytes === null
              ? m.cardConsentKeepsLittle()
              : m.cardConsentKeepsUpTo({ size: fileSizeWords(reach.storageBytes) }),
        },
      ],
    },
  ];
}

type Files = Extract<ListedLook, { state: "runbook" }>["files"];

/** The files a page cannot show as text, with their sizes, or nothing when it shows every one. */
export function otherFilesLine(files: Files): string | undefined {
  const others = files.filter((file) => file.text === undefined);
  if (others.length === 0) return undefined;
  return m.communityOtherFiles({
    files: formatList(others.map((file) => `${file.name} (${fileSizeWords(file.size)})`)),
  });
}

/** What a runbook runs; `here` is the computer it would run on. */
export const runsLine = (panels: number, here: string): string =>
  panels > 0 ? m.cardConsentRunbookPanels({ count: panels, here }) : m.cardConsentGuidanceOnly();

/** A listed day is a date alone, so no time zone may move it. */
const dayWords = (day: string) =>
  formatLanguageDate(new Date(`${day}T00:00:00Z`), {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

export const versionLine = ({ version, listedOn }: ListedAbout["versions"][number]): string =>
  m.communityVersionShared({ version, day: dayWords(listedOn) });
