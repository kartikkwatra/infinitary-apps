import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { OpeningView } from "./openingState";

/** The screen's words for one view, in the language it speaks. */
export type OpeningWords = {
  line: string;
  why?: string;
  /** The percentage that arrived, drawn as a bar. */
  bar?: number;
  /** The button that tries at once, and under it what the page does by itself. */
  again?: { press: string; note?: string };
  /** The first mate dims and the dot fills: nothing is on its way. */
  still: boolean;
  /** The page's last words stand without the dot, which says how a start goes. */
  last?: boolean;
};

/** `here` says the computer is the one this browser runs on, which Tailscale has no part in. */
export function openingWords(
  view: Exclude<OpeningView, { say: "form" }>,
  computer: string | null,
  here: boolean,
): OpeningWords {
  const again = () => ({
    press: m.settingsDevicesTryAgain(),
    note: m.devicesBrowserOpeningGoesOn(),
  });
  const reaching = () =>
    computer ? m.phoneReachReaching({ computer }) : m.devicesBrowserOpeningReaching();
  switch (view.say) {
    case "reaching":
      return { line: reaching(), still: false };
    case "cards":
      return { line: m.devicesBrowserOpeningCards(), still: false };
    case "downloading": {
      // Rounded down, so it never says 100 while a file is still on its way.
      const percent = view.of > 0 ? Math.floor((view.bytes * 100) / view.of) : 0;
      return {
        line: m.devicesBrowserOpeningLoading({ percent: formatNumber(percent) }),
        bar: percent,
        still: false,
      };
    }
    case "away":
      return {
        line: view.trying ? reaching() : m.phoneReachOutOfReach(),
        why:
          view.why === "offline"
            ? m.devicesBrowserOpeningOffline()
            : here
              ? m.devicesBrowserOpeningSilentHere()
              : computer
                ? m.devicesBrowserOpeningSilent({ computer })
                : m.devicesBrowserOpeningSilentUnnamed(),
        again: again(),
        still: !view.trying,
      };
    case "part-missing":
      return {
        line: view.trying ? reaching() : m.devicesBrowserOpeningPart(),
        why: m.devicesBrowserOpeningPartWhy(),
        again: { press: m.settingsDevicesTryAgain() },
        still: !view.trying,
      };
    case "control-off":
      return {
        line: view.trying ? reaching() : m.devicesBrowserOpeningYes(),
        why: m.devicesBrowserOpeningYesWhy(),
        again: again(),
        still: false,
      };
    case "words":
      return { line: view.words, still: false, last: view.last };
  }
}
