import { z } from "zod";

/** What the usage reads take, apart from what they answer (usage.ts, usageWrapped.ts). */

export const USAGE_PERIODS = ["7d", "30d", "all"] as const;

export const usagePeriodSchema = z.enum(USAGE_PERIODS);
export type UsagePeriod = z.infer<typeof usagePeriodSchema>;

/**
 * Which work: everything, task work (a task's own turns and the supporting
 * model calls made for it), the Firstmate's own conversation, or other
 * work - model calls tied to no task, or to a task the record no longer has.
 */
export const USAGE_SCOPES = ["all", "task", "firstmate", "other"] as const;

export const usageScopeSchema = z.enum(USAGE_SCOPES);
export type UsageScope = z.infer<typeof usageScopeSchema>;

export const usageQuerySchema = z.strictObject({
  period: usagePeriodSchema,
  scope: usageScopeSchema,
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/** The most tasks one read lists. */
export const USAGE_TASKS_MAX = 5000;

export const usageTaskSortSchema = z.enum(["newest", "highest-cost"]);
export type UsageTaskSort = z.infer<typeof usageTaskSortSchema>;

/** Recent tasks over a period and kind of work, ordered before the limit. */
export const usageTasksQuerySchema = z.strictObject({
  period: usagePeriodSchema,
  scope: usageScopeSchema,
  limit: z.number().int().min(1).max(USAGE_TASKS_MAX),
  sort: usageTaskSortSchema.optional(),
});
export type UsageTasksQuery = z.infer<typeof usageTasksQuerySchema>;

/**
 * Cost per task (docs/usage.md): the finished tasks a period's chart needs,
 * each counted with its reviews. The read reaches back one window before
 * the period starts, so the period's first point has a full window.
 */
export const usageTaskCostsQuerySchema = z.strictObject({ period: usagePeriodSchema });
export type UsageTaskCostsQuery = z.infer<typeof usageTaskCostsQuerySchema>;

export const USAGE_WRAPPED_PERIODS = ["year", "30d", "all"] as const;

export const usageWrappedQuerySchema = z.strictObject({
  period: z.enum(USAGE_WRAPPED_PERIODS),
});
export type UsageWrappedQuery = z.infer<typeof usageWrappedQuerySchema>;

/** How often an open Wrapped reads its numbers again. */
export const WRAPPED_POLL_MS = 10 * 60_000;
