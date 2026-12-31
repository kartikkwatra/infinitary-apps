import type { AddedUpdateAnswer } from "@shared/addedItems";
import * as m from "@shared/i18n/messages.generated";
import type { ShareStart } from "@shared/listingShare";
import type { ListedAddAnswer, ListedRow } from "@shared/listings";
import { refusalWords, type SharedKind, shareRefusal } from "./communityWords";

/**
 * How one item of the phone's Community stands and what may be pressed on it,
 * for its row (./phoneCommunityPage.ts) and its own page (./phoneCommunityItem.ts) alike.
 */

export type PhoneCommunityPress = {
  kind: "add" | "update" | "turn-on" | "remove" | "share" | "take-back";
  /** The listing's, the added item's or the made item's own id. */
  id: string;
  item: SharedKind;
  label: string;
  /** What a screen reader hears, naming the item. */
  name: string;
  /** The question that comes first. */
  ask?: { question: string; confirm: string; keep: string };
};

/** The answer to a row's last press as the computer gave it; without one, `failed` says why none came. */
export type PhoneCommunitySaid =
  | { kind: "add"; answer: ListedAddAnswer | null; failed?: string }
  | { kind: "update"; answer: AddedUpdateAnswer | null; failed?: string }
  | { kind: "turn-on" | "remove"; answer: unknown; failed?: string }
  | { kind: "share" | "take-back"; answer: ShareStart | null; failed?: string };

/** What stands beside an item: its button, or the word in place of one, and why its last press came to nothing. */
export type PhoneCommunityStands = {
  state?: string;
  error?: string;
  presses: PhoneCommunityPress[];
};

/** How an item of the public list stands with the first mate's computer. */
export function listedStands(
  {
    id,
    kind,
    name,
    mine,
    blocked,
    update,
    added,
  }: Pick<ListedRow, "id" | "kind" | "name" | "mine" | "blocked" | "update" | "added">,
  said: PhoneCommunitySaid | undefined,
): PhoneCommunityStands {
  const state = mine
    ? m.communityMine()
    : blocked
      ? m.settingsPolicyBlocked()
      : added && update === undefined
        ? m.communityAdded()
        : undefined;
  if (state !== undefined) return { state, presses: [] };
  const press: PhoneCommunityPress =
    update === undefined
      ? {
          kind: "add",
          id,
          item: kind,
          label: m.communityAdd(),
          name: m.communityAddNamed({ name }),
        }
      : updatePress(id, kind, name, update);
  return { ...pressError(said), presses: [press] };
}

export function updatePress(
  id: string,
  item: SharedKind,
  name: string,
  version: string,
): PhoneCommunityPress {
  return {
    kind: "update",
    id,
    item,
    label: m.settingsAddedUpdate(),
    name: m.settingsAddedUpdateNamed({ name, version }),
  };
}

/** Why a row's last press came to nothing, or nothing when it did what it says. */
export function pressError(said: PhoneCommunitySaid | undefined): { error?: string } {
  const error = said && pressRefusal(said);
  return error ? { error } : {};
}

function pressRefusal(said: PhoneCommunitySaid): string | undefined {
  switch (said.kind) {
    case "add":
      if (said.answer === null) return m.communityWhyUnfetched();
      return said.answer.state === "refused" ? refusalWords(said.answer.why) : undefined;
    case "update":
      return said.answer === null || said.answer.went === "refused"
        ? m.settingsAddedUpdateFailed()
        : undefined;
    case "turn-on":
    case "remove":
      return said.failed;
    case "share":
    case "take-back":
      if (said.answer === null) return shareRefusal(null, said.kind);
      return said.answer.started ? undefined : shareRefusal(said.answer, said.kind);
  }
}
