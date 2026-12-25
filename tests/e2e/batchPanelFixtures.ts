import type { Page } from "@playwright/test";

/**
 * Shared by the Batches panel's journey files. Each spec keeps the launch its
 * own journeys start from, so an edit to one launch runs only that spec.
 */

export const PANEL = "batches-panel";
export const REPO = "repo-meterlab";
export const HEAD = "9f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6";
export const BRANCH = "infinitary-batch/7c41";

export const CHANGES = {
  parser: "fix(parser): read dates with a time zone",
  export: "feat(export): add a CSV export",
  legend: "fix(chart): keep the legend inside the chart",
  axis: "fix(chart): label the time axis in local time",
} as const;

export const RUNNING = [{ name: "unit-tests", status: "in_progress", conclusion: null }];

/** The panel on its rail. */
export function batchesPanel(page: Page) {
  return page.locator(`[data-side-panel="${PANEL}"]`);
}
