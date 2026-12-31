import { mergeEffectOf } from "./cardActionEffects.ts";
import { DECLINE_ACTION_ID } from "./cardLeave.ts";
import { type Card, type CardAction, MERGE_NOT_NOW_ID } from "./cards.ts";
import { englishOf, type SaidPart, saidPart, wordedLine } from "./i18n/said.ts";
import type { PutOffUntil } from "./putOff.ts";

const UNTIL_FOLLOWS = {
  close: "cardFollowsUntilClose",
  date: "cardFollowsUntilDate",
  event: "cardFollowsUntilEvent",
  word: "cardFollowsUntilWord",
} as const satisfies Record<PutOffUntil["kind"], string>;

/**
 * The app's line for a button whose press the app itself carries out, from
 * the action's typed facts alone. Undefined for a press that returns to its
 * author, who owes the line (`refuseMissingFollows`), and for a merge or a
 * kept write, whose card already says what the click does.
 */
function appFollowsOf(action: CardAction): SaidPart | undefined {
  if (action.critique) return saidPart("cardFollowsCritique");
  if (action.advise) return saidPart("cardFollowsAdvise");
  if (action.care) return saidPart("cardFollowsCareful");
  if (action.id === DECLINE_ACTION_ID) return saidPart("cardFollowsDecline");
  if (action.until) return saidPart(UNTIL_FOLLOWS[action.until.kind]);
  const effect = action.effect;
  if (effect?.kind === "settle") return saidPart("cardFollowsDiscard");
  if (effect?.kind !== "open") return undefined;
  if (effect.target === "wrapped") return saidPart("cardFollowsOpenWrapped");
  if (effect.target === "browser")
    return saidPart(effect.savedSignIn ? "cardFollowsSavedSignIn" : "cardFollowsOpenBrowser");
  return saidPart(effect.folder ? "cardFollowsChooseFolder" : "cardFollowsOpenSettings");
}

/** A press the app carries out whose card says what it does, so its button takes no line. */
const tellsOnItsCard = (action: CardAction): boolean =>
  mergeEffectOf(action) !== undefined || action.effect?.kind === "request_write";

/** The author's line where a button shows it; undefined where the app words the press or its card does. */
export function authorFollowsOf(action: CardAction): string | undefined {
  return appFollowsOf(action) || tellsOnItsCard(action) ? undefined : action.follows;
}

/**
 * The card as shown, each button of a first mate's or crewmate's card with
 * its one line on what follows the press: the app's where the app carries the
 * press out, else its author's. A merge and a kept write show none, whatever
 * their author wrote (`tellsOnItsCard`). The core adds the app's to the card
 * it shows, as it adds Decline, so the window and the phones read one line;
 * the saved card holds only its author's words. A card written before the
 * line keeps its author's buttons without one.
 */
export function withFollows<C extends Pick<Card, "author" | "actions">>(card: C): C {
  if (card.author === "host" || card.actions.length === 0) return card;
  const merges = card.actions.some((action) => mergeEffectOf(action));
  return {
    ...card,
    actions: card.actions.map((action) => {
      const said =
        appFollowsOf(action) ??
        // The app's own Not now beside a merge declares nothing but its id.
        (merges && action.id === MERGE_NOT_NOW_ID && !action.follows
          ? saidPart("cardFollowsMergeNotNow")
          : undefined);
      if (tellsOnItsCard(action)) return { ...action, follows: undefined };
      if (!said) return action;
      return { ...action, follows: englishOf(said), followsSaid: said };
    }),
  };
}

/** A button's line in the process's language; undefined when it has none. */
export function followsWords(
  action: Pick<CardAction, "follows" | "followsSaid">,
): string | undefined {
  if (!action.follows) return undefined;
  return action.followsSaid
    ? wordedLine({ text: action.follows, said: action.followsSaid })
    : action.follows;
}
