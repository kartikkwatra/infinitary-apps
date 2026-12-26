import type { Scenario, ScenarioAnswer, ScenarioRequest } from "../mockProvider";
import { latestServedTurn } from "../providerRequest";

/** A note, then two decisions eight seconds apart, from one turn of the first mate. */
export const FOCUS_ARRIVALS = "focus journey: arrivals";
export const FOCUS_NOTE = "The review is ready to read";
export const FOCUS_FIRST = "Plan the gate";
export const FOCUS_SECOND = "Plan the berth";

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
    if (!turn?.segments.some((segment) => segment.body.includes(FOCUS_ARRIVALS))) return undefined;
    const step = turn.toolResults.length;
    if (step === 0) return emit(FOCUS_NOTE, false);
    if (step === 1) return emit(FOCUS_FIRST, true);
    if (step === 2) return emit(FOCUS_SECOND, true, 8_000);
    return { text: "Shown." };
  };
