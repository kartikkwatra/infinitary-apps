import { describe, expect, it } from "vitest";
import { readCatalogs } from "../scripts/generate-messages";

// The ask: small labels read in sentence
// case, and space sets facts apart across the whole app, in every language.

/** Names shown alone as a heading, a tag or a speaker, where no style leads them with a capital. */
const LABELS = [
  "accountsConnectCrewOnly",
  "accountsCustomApiColumnFirstmate",
  "accountsCustomApiColumnModel",
  "accountsCustomApiColumnStatus",
  "batchesPanelWaitingHeading",
  "cardFileLabel",
  "cardSoundWord",
  "cardThreadWhoCaptain",
  "cardThreadWhoCrewmate",
  "cardThreadWhoFirstmate",
  "cardThreadWhoHost",
  "nowPanelBoardLaneDropped",
  "nowPanelBoardLaneEarlier",
  "nowPanelGroupEarlier",
  "nowPanelGroupPinned",
  "phoneCardBrowser",
  "taskGroupBacklog",
  "taskGroupLanded",
  "taskGroupPutOffByYou",
  "taskGroupQueued",
  "taskGroupWaiting",
  "taskGroupWaitingOnOthers",
  "taskGroupWorking",
];

const catalogs = Object.entries(readCatalogs()).map(
  ([tag, text]) => [tag, JSON.parse(text) as Record<string, unknown>] as const,
);

/** Every wording of one message: its one text, or each plural form and branch. */
function wordings(message: unknown): string[] {
  if (typeof message === "string") return [message];
  if (message === null || typeof message !== "object") return [];
  return Object.entries(message).flatMap(([key, value]) =>
    key === "plural" || key === "select" ? [] : wordings(value),
  );
}

describe("the words of every language", () => {
  it.each(catalogs)("%s sets facts apart by space, never by a dot", (_tag, messages) => {
    const dotted = Object.keys(messages).filter((name) =>
      wordings(messages[name]).some((words) => /(^|\s)[·•・](\s|$)/.test(words)),
    );
    expect(dotted).toEqual([]);
  });

  it.each(catalogs)(
    "%s writes each label in sentence case where it has capitals",
    (_tag, messages) => {
      const wrong = LABELS.filter((name) => {
        const words = wordings(messages[name]);
        return words.length === 0 || words.some((each) => /^\p{Ll}|^\p{Lu}{4}/u.test(each));
      });
      expect(wrong).toEqual([]);
    },
  );
});
