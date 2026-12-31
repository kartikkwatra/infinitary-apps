import type { DecisionCards } from "@shared/decisionCards";
import { englishOf, type Said, type SaidPart, said, saidList, saidPart } from "@shared/i18n/said";
import type { Reasoning } from "@shared/reasoning";
import type { RepoDelivery } from "@shared/repos";
import type { Rigor } from "@shared/rigor";
import type { PlaceFact } from "@shared/signIns";

/**
 * What a task's field edit changed, as its record's note says it (docs/i18n.md,
 * "Saved facts"): one flat list of the app's own messages, each filling its
 * blanks with words only, so a list item never holds another message. A
 * setting's value and where it came from are closed sets, so each pair is its
 * own message rather than a fill. Each item's English is the change as the
 * first mate's tool answer reads it.
 */

type PolicySource = "task" | "project";

const DELIVERY_CHANGE = {
  "direct-pr": { task: "recordChangeDeliveryPullTask", project: "recordChangeDeliveryPullProject" },
  "queue-pr": {
    task: "recordChangeDeliveryBatchedTask",
    project: "recordChangeDeliveryBatchedProject",
  },
  "local-only": {
    task: "recordChangeDeliveryLocalTask",
    project: "recordChangeDeliveryLocalProject",
  },
} as const satisfies Record<RepoDelivery, Record<PolicySource, string>>;

const MERGING_CHANGE = {
  on: { task: "recordChangeMergingOnTask", project: "recordChangeMergingOnProject" },
  off: { task: "recordChangeMergingAsksTask", project: "recordChangeMergingAsksProject" },
} as const;

const RIGOR_CHANGE = {
  quick: { task: "recordChangeRigorQuickTask", project: "recordChangeRigorQuickProject" },
  standard: { task: "recordChangeRigorDefaultTask", project: "recordChangeRigorDefaultProject" },
  reviewed: { task: "recordChangeRigorCarefulTask", project: "recordChangeRigorCarefulProject" },
} as const satisfies Record<Rigor, Record<PolicySource, string>>;

const DECISION_CARDS_CHANGE = {
  ask: { task: "recordChangeDecisionAskTask", project: "recordChangeDecisionAskProject" },
  recommend: {
    task: "recordChangeDecisionRecommendTask",
    project: "recordChangeDecisionRecommendProject",
  },
  choose: { task: "recordChangeDecisionChooseTask", project: "recordChangeDecisionChooseProject" },
} as const satisfies Record<DecisionCards, Record<PolicySource, string>>;

export function deliveryChange(value: RepoDelivery, source: PolicySource): SaidPart {
  return saidPart(DELIVERY_CHANGE[value][source]);
}

export function mergingChange(on: boolean, source: PolicySource): SaidPart {
  return saidPart(MERGING_CHANGE[on ? "on" : "off"][source]);
}

export function rigorChange(value: Rigor, source: PolicySource): SaidPart {
  return saidPart(RIGOR_CHANGE[value][source]);
}

export function decisionCardsChange(value: DecisionCards, source: PolicySource): SaidPart {
  return saidPart(DECISION_CARDS_CHANGE[value][source]);
}

const REASONING_CHANGE = {
  off: "recordChangeReasoningOff",
  minimal: "recordChangeReasoningMinimal",
  low: "recordChangeReasoningLow",
  medium: "recordChangeReasoningMedium",
  high: "recordChangeReasoningHigh",
  xhigh: "recordChangeReasoningExtraHigh",
  max: "recordChangeReasoningMax",
  // A saved pick never names the model's own effort: clearing it reads `recordChangeReasoningModels`.
  default: "recordChangeReasoningModels",
} as const satisfies Record<Reasoning["level"], string>;

/** A reasoning pick, Persistent being Max with its mark; none follows Models. */
export function reasoningChange(
  pick: { level: Reasoning["level"]; persistent?: boolean } | undefined,
): SaidPart {
  if (!pick) return saidPart("recordChangeReasoningModels");
  if (pick.persistent && pick.level === "max") return saidPart("recordChangeReasoningPersistent");
  return saidPart(REASONING_CHANGE[pick.level]);
}

/**
 * Where a task runs once its own Runs on changed, as its Details row reads it:
 * Automatic, this computer, a computer by name or another macOS user on this
 * Mac, and where the setting came from. None when the row says only this
 * computer.
 */
export type RunsOnPlace =
  | { kind: "automatic" }
  | { kind: "here" }
  | { kind: "cloud" }
  | { kind: "named"; name: string }
  | { kind: "as"; user: string };

export function runsOnPlaceOf(label: string | PlaceFact, english: string): RunsOnPlace {
  if (typeof label === "string") return { kind: "named", name: label };
  if (label.m === "placeRunningAs") return { kind: "as", user: label.a.user };
  if (label.m === "placeOn") return { kind: "named", name: label.a.computer };
  // No change message words this place, so the list item names it as the row did.
  return { kind: "named", name: english };
}

export function runsOnChange(
  where: { place: RunsOnPlace; source: "task" | "parent" | "project" } | undefined,
): SaidPart {
  if (!where) return saidPart("recordChangeRunsOnHere");
  const { place, source } = where;
  switch (place.kind) {
    case "automatic":
      return saidPart(
        source === "task"
          ? "recordChangeRunsOnAutomaticTask"
          : source === "parent"
            ? "recordChangeRunsOnAutomaticParent"
            : "recordChangeRunsOnAutomaticProject",
      );
    case "here":
      return saidPart(
        source === "task"
          ? "recordChangeRunsOnHereTask"
          : source === "parent"
            ? "recordChangeRunsOnHereParent"
            : "recordChangeRunsOnHereProject",
      );
    case "cloud":
      return saidPart(
        source === "task"
          ? "recordChangeRunsOnCloudTask"
          : source === "parent"
            ? "recordChangeRunsOnCloudParent"
            : "recordChangeRunsOnCloudProject",
      );
    case "named": {
      const computer = place.name;
      return source === "task"
        ? saidPart("recordChangeRunsOnNamedTask", { computer })
        : source === "parent"
          ? saidPart("recordChangeRunsOnNamedParent", { computer })
          : saidPart("recordChangeRunsOnNamedProject", { computer });
    }
    case "as": {
      const user = place.user;
      return source === "task"
        ? saidPart("recordChangeRunsOnAsTask", { user })
        : source === "parent"
          ? saidPart("recordChangeRunsOnAsParent", { user })
          : saidPart("recordChangeRunsOnAsProject", { user });
    }
  }
}

/**
 * The note a field edit writes: "updated:" and its changes as one list, and
 * the direction it cites once at the end. None when nothing changed.
 */
export function fieldEditSaid(
  changes: readonly SaidPart[],
  direction: string | undefined,
): Said | undefined {
  const [first, ...rest] = changes;
  if (!first) return undefined;
  const list = saidList([first, ...rest]);
  return direction
    ? said("recordNoteTaskUpdatedFrom", { changes: list, direction })
    : said("recordNoteTaskUpdated", { changes: list });
}

/** A change as the first mate's tool answer reads it, with the direction it cites, if any. */
export function changeWords(change: SaidPart, from = ""): string {
  return `${englishOf(change)}${from}`;
}
