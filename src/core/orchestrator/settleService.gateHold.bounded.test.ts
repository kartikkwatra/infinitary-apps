import { describe, expect, it } from "vitest";
import type { TaskGate } from "../storage/taskRecords";
import { gateHoldWords } from "./settleService";

/**
 * The rule (INF-16161's follow-up): a gate on the task holds a merge the
 * captain did not click only while something can end it where the task
 * stands. A parked decision the merge itself does not end, a timed hold, an
 * outside event's hold and an app update's hold always hold it; a check-back
 * on a running job, a parked decision on a card that waits on the merge
 * itself and an allowance reset on started work hold nothing, the last since
 * only open work's start sweep ends one (docs/task-graph.md, "Gates on active
 * rows"); an allowance reset on open work still holds it.
 * A bounded check: every live status and every gate shape a writer sets,
 * 2 × 12 = 24 cases, on the real `gateHoldWords`.
 */

const UNTIL = Date.UTC(2026, 11, 20, 23, 0);
/** A card whose wait is on the merge itself, such as the story note of work that merges on its own. */
const STORY_NOTE = "card-meter-story";

type Ends = "captain" | "app" | "allowance" | "none";

type Shape = { name: string; gate: TaskGate | null; checkBack?: number; ends: Ends };

/** Each gate as the writer named beside it sets it. */
const SHAPES: Shape[] = [
  { name: "no gate", gate: null, ends: "none" },
  // `IdleLadder.syncCaptainGate` from a crewmate's card, and a parked decision.
  { name: "a parked decision", gate: { kind: "captain", ref: "card-meter-plan" }, ends: "captain" },
  // `IdleLadder.syncCaptainGate` from a crewmate's wait on the captain with no card.
  {
    name: "a wait on the captain with no card",
    gate: { kind: "captain", reason: "which meter vendor to keep" },
    ends: "captain",
  },
  // `IdleLadder.syncCaptainGate` from the story note of work that merges on its own.
  { name: "a story note", gate: { kind: "captain", ref: STORY_NOTE }, ends: "none" },
  // `TaskService.turns.hold` on started work, `start_after` at_time on open work.
  {
    name: "a timed hold",
    gate: { kind: "at-time", until: UNTIL, reason: "the nightly run" },
    ends: "app",
  },
  // `HoldRules.watchStart`, a wait with no time that its rule's event ends.
  {
    name: "an outside event",
    gate: { kind: "at-time", reason: "the deploy run", ref: "rule-deploy-run" },
    ends: "app",
  },
  // `HoldRules` through `TaskService.turns.hold`, a hold an app update ends sooner.
  {
    name: "an app update",
    gate: { kind: "at-time", until: UNTIL, update: { device: "mac-studio", version: "0.8.21" } },
    ends: "app",
  },
  // A report's check-back on a running job.
  { name: "a check-back", gate: { kind: "at-time", until: UNTIL }, checkBack: UNTIL, ends: "none" },
  // A first mate's hold set after an earlier report's check-back at another time.
  {
    name: "a timed hold beside an older check-back",
    gate: { kind: "at-time", until: UNTIL + 3_600_000, reason: "the nightly run" },
    checkBack: UNTIL,
    ends: "app",
  },
  // `reasoningWaitGate`, a level's allowance.
  {
    name: "a level's allowance",
    gate: { kind: "quota-reset", ref: "bucket:high" },
    ends: "allowance",
  },
  // A level with no model placed (`ReasoningHolds.holdForReasoning`).
  {
    name: "an empty level",
    gate: { kind: "quota-reset", ref: "bucket:premium", cause: "empty" },
    ends: "allowance",
  },
  // `start_after` when_quota_resets naming a provider.
  {
    name: "a provider's allowance",
    gate: { kind: "quota-reset", ref: "openai-codex" },
    ends: "allowance",
  },
];

const STATUSES = ["open", "active"] as const;

type Case = { status: (typeof STATUSES)[number]; shape: Shape };

/** The words the rule says the merge is held with, worked out from the case. */
function expectedWords({ status, shape }: Case): string | undefined {
  switch (shape.ends) {
    case "captain":
      return "the task is parked on the captain";
    case "app":
      return "the task is waiting for its scheduled continuation";
    case "allowance":
      return status === "open" ? "the task is waiting for your plan's allowance" : undefined;
    case "none":
      return undefined;
  }
}

function recordOf({ status, shape }: Case): Parameters<typeof gateHoldWords>[0] {
  return {
    status,
    gate: shape.gate,
    delivery:
      shape.checkBack === undefined
        ? null
        : {
            checkBack: {
              at: shape.checkBack - 3_600_000,
              until: shape.checkBack,
              waitingFor: "the nightly build",
            },
          },
  };
}

describe("a gate on the task holds a merge the captain did not click", () => {
  it("only while something ends it where the task stands, for every live status and gate", () => {
    const cases = STATUSES.flatMap((status) => SHAPES.map((shape) => ({ status, shape })));
    expect(cases).toHaveLength(24);
    const wrong = cases.flatMap((c) => {
      const held = gateHoldWords(recordOf(c), new Set([STORY_NOTE]));
      const want = expectedWords(c);
      return held === want ? [] : [`${c.status}, ${c.shape.name}: held ${held}, want ${want}`];
    });
    expect(wrong).toEqual([]);
  });
});
