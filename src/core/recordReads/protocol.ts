import type {
  UsageQuery,
  UsageSummary,
  UsageTaskCosts,
  UsageTaskCostsQuery,
  UsageTasks,
  UsageTasksQuery,
} from "@shared/usage";
import type { UsageWrapped, UsageWrappedQuery } from "@shared/usageWrapped";
import type { PlacedWorkAnswer, PlacedWorkRead } from "../routing/placedWork";
import type { CardSearchSlice, CardSearchSliceAnswer } from "../storage/cardSearch";
import type { RecentFamilies } from "../storage/costLimitStore";
import type { WarmableTable } from "../storage/queryIndexes";
import type { SavedWorkPage } from "../storage/savedWork";
import type { SessionTurnsRead } from "../storage/sessionTurns";
import type {
  ClosedTaskSearch,
  ClosedTaskSearchInput,
  TaskSelection,
  TaskSelectionInput,
} from "../storage/taskSelection";
import type { WindowUsage, WindowUsageInput } from "../storage/windowUsage";

export type WarmTableInput = {
  table: WarmableTable;
  afterRowid: number;
  limit: number;
};

/** That a task's rows were read; the caller reads them again itself (`warmTaskRows`). */
export type WarmTaskAnswer = { warmed: true };

export type WarmTableAnswer = {
  nextRowid: number | null;
};

/** The cost limit row's count (`CostLimitStore.recent`): the limit in dollars, or null for none. */
export type CostLimitRecentInput = { limitUsd: number | null; since: number };

export type RecordRead =
  | { kind: "tasks"; input: TaskSelectionInput }
  | { kind: "closed"; input: ClosedTaskSearchInput }
  | { kind: "cards"; input: CardSearchSlice }
  | { kind: "placed"; input: PlacedWorkRead }
  | { kind: "usageSummary"; input: { query: UsageQuery; now: number } }
  | { kind: "usageTasks"; input: { query: UsageTasksQuery; now: number } }
  | { kind: "usageTaskCosts"; input: { query: UsageTaskCostsQuery; now: number } }
  | { kind: "usageWrapped"; input: { query: UsageWrappedQuery; now: number } }
  | { kind: "costLimitRecent"; input: CostLimitRecentInput }
  | { kind: "windowUsage"; input: WindowUsageInput }
  | { kind: "savedWork"; input: { after: number; limit: number } }
  | { kind: "sessionTurns"; input: { path: string } }
  | { kind: "warmTask"; input: { taskId: string } }
  | { kind: "warmTable"; input: WarmTableInput };
export type RecordAnswer =
  | TaskSelection
  | ClosedTaskSearch
  | CardSearchSliceAnswer
  | PlacedWorkAnswer
  | UsageSummary
  | UsageTasks
  | UsageTaskCosts
  | UsageWrapped
  | RecentFamilies
  | WindowUsage
  | SavedWorkPage
  | SessionTurnsRead
  | WarmTaskAnswer
  | WarmTableAnswer;
export type RecordParent =
  | { type: "open"; path: string }
  | { type: "batch"; reads: { id: number; request: RecordRead }[] };
export type RecordChild =
  | { type: "ready" }
  | { type: "failed"; message: string }
  | { type: "answer"; id: number; answer: RecordAnswer }
  | { type: "error"; id: number; message: string };
