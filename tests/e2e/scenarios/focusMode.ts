import type { Scenario, ScenarioAnswer, ScenarioRequest } from "../mockProvider";
import { calledTool, latestServedTurn } from "../providerRequest";

/** A note, then two decisions eight seconds apart, from one turn of the first mate. */
export const FOCUS_ARRIVALS = "focus journey: arrivals";
export const FOCUS_NOTE = "The review is ready to read";
export const FOCUS_FIRST = "Plan the gate";
export const FOCUS_SECOND = "Plan the berth";

/** A note alone, from the first mate. */
export const FOCUS_ONE_NOTE = "focus journey: one note";

/** A crewmate's decision, which reaches the stage only once its turn closes out. */
export const FOCUS_CREW_PROMPT_MARKER = "bring back the ferry plan";
export const FOCUS_CREW = "Plan the ferry";

const emit = (title: string, asks: boolean, afterMs?: number): ScenarioAnswer => ({
  calls: [
    {
      name: "emit_card",
      args: {
        title,
        body: `<p>${title}.</p>`,
        ...(asks
          ? {
              actions: [
                { id: "go", label: "Go ahead", default: true },
                { id: "wait", label: "Leave it" },
              ],
            }
          : {}),
      },
    },
  ],
  ...(afterMs ? { afterMs } : {}),
});

export const focusArrivals: Scenario =
  (): ((request: ScenarioRequest) => ScenarioAnswer | undefined) =>
  ({ body, isFirstmate, wantsStream }) => {
    if (!isFirstmate || !wantsStream) return undefined;
    const turn = latestServedTurn(body);
    const said = (words: string) => turn?.segments.some((segment) => segment.body.includes(words));
    if (!turn || (!said(FOCUS_ARRIVALS) && !said(FOCUS_ONE_NOTE))) return undefined;
    const step = turn.toolResults.length;
    if (said(FOCUS_ONE_NOTE)) return step === 0 ? emit(FOCUS_NOTE, false) : { text: "Shown." };
    if (step === 0) return emit(FOCUS_NOTE, false);
    if (step === 1) return emit(FOCUS_FIRST, true);
    if (step === 2) return emit(FOCUS_SECOND, true, 8_000);
    return { text: "Shown." };
  };

export const focusCrewDecision: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(FOCUS_CREW_PROMPT_MARKER)) return undefined;
    if (!calledTool(body, "emit_card")) return emit(FOCUS_CREW, true);
    // The close-out comes after the card, so the window reads it off the stage first.
    return { text: "done", afterMs: 1_000 };
  };
