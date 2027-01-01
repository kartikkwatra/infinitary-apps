import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer } from "../mockProvider";

/**
 * A first mate that withdraws cards it put up while the captain still had
 * unsent picks on them (an outside report of eight cards whose picks went
 * with them). Each of the captain's messages names the card by its marker,
 * and the stand-in withdraws exactly that card through the real tool. The
 * survey's withdrawal waits for `releaseThreadAnswer`, so the spec places it
 * between two keys the captain types.
 */
export const WITHDRAW_PROMPT = "withdraw the card about the";

export type WithdrawnCard = { id: string; subject: string; title: string };
export const SURVEY: WithdrawnCard = {
  id: "card-fm-survey-start",
  subject: "survey",
  title: "Choose where the survey starts",
};
export const TIDES: WithdrawnCard = {
  id: "card-fm-tide-table",
  subject: "tide table",
  title: "Pick the tide table",
};
export const BUOYS: WithdrawnCard = {
  id: "card-fm-buoy-colour",
  subject: "buoys",
  title: "Pick the buoy color",
};
export const WITHDRAW_REASON = "The harbour office moved the survey, so I will ask again";

export const endedCardPicks: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }): ScenarioAnswer | undefined => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const named = [SURVEY, TIDES, BUOYS].filter((card) =>
      latestUserTail.includes(`${WITHDRAW_PROMPT} ${card.subject}`),
    );
    if (named.length === 0) return undefined;
    const calls = named.map(
      (card): ScriptedCall => ({
        name: "close_card",
        args: { card_id: card.id, reason: WITHDRAW_REASON },
      }),
    );
    return named.includes(SURVEY) ? { threadHeld: calls } : { calls };
  };
