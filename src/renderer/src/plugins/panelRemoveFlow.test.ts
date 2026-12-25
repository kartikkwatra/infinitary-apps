import { describe, expect, it } from "vitest";
import {
  IDLE,
  type RemovablePanel,
  type RemoveInput,
  type RemoveState,
  stepRemove,
} from "./panelRemoveFlow";

/**
 * Formal verification, rule 2 (the captain's report that a panel could not
 * be removed by hand, and the approved plan's question before every
 * removal): a panel is removed only after Remove is pressed in its
 * question. Bounded: every sequence of up to six inputs a person and the
 * core can give - asking about one of two panels, Remove, Cancel or Escape,
 * the core's answers - run through the one step every door takes. The
 * person's own inputs through the window's doors are
 * `tests/browser/panelRemoveWindow.ts` and `tests/browser/panelRemoveRow.ts`.
 */

const CLOCK: RemovablePanel = { id: "tokyo-clock", title: "Tokyo clock", maker: null };
const PRS: RemovablePanel = { id: "open-prs", title: "Open PRs", maker: "Acme Tools" };

const INPUTS: readonly RemoveInput[] = [
  { kind: "ask", panel: CLOCK },
  { kind: "ask", panel: PRS },
  { kind: "remove" },
  { kind: "close" },
  { kind: "removed" },
  { kind: "refused", refusal: { kind: "building", taskKey: "INF-12" } },
  { kind: "refused", refusal: { kind: "failed" } },
];

function* sequences(length: number): Generator<RemoveInput[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const input of INPUTS) yield [...head, input];
}

describe("a panel is removed only after Remove is pressed in its question", () => {
  it("holds for every sequence of up to six inputs", () => {
    let checked = 0;
    for (let length = 1; length <= 6; length += 1) {
      for (const sequence of sequences(length)) {
        let state: RemoveState = IDLE;
        // What the person saw asked last, and whether a removal of it already went.
        let shown: RemovablePanel | null = null;
        let sentForShown = false;
        for (const input of sequence) {
          const before = state;
          const step = stepRemove(state, input);
          state = step.state;
          if (step.remove) {
            expect(input.kind).toBe("remove");
            expect(before.kind).toBe("asking");
            expect(step.remove).toBe(shown);
            expect(sentForShown).toBe(false);
            sentForShown = true;
          }
          if (input.kind === "ask" && before.kind !== "removing") {
            shown = input.panel;
            sentForShown = false;
          }
          // Remove pressed while the question asks always removes.
          if (input.kind === "remove" && before.kind === "asking")
            expect(step.remove).toBe(before.panel);
        }
        checked += 1;
      }
    }
    // 7 + 7² + … + 7⁶ sequences.
    expect(checked).toBe(137256);
  });

  it("leaves a running removal's question up through Cancel, Escape and another ask", () => {
    const removing = stepRemove({ kind: "asking", panel: CLOCK }, { kind: "remove" }).state;
    expect(removing).toEqual({ kind: "removing", panel: CLOCK });
    expect(stepRemove(removing, { kind: "close" }).state).toBe(removing);
    expect(stepRemove(removing, { kind: "ask", panel: PRS }).state).toBe(removing);
  });
});
