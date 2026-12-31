/**
 * The app's own reads a panel may declare (talk-to-personalize Step 4,
 * captain decision Q3: app data through the read catalog). Each is a read
 * catalog entry (`src/shared/reads.ts`); the host serves a panel exactly
 * the names its manifest lists, and nothing else in the catalog.
 */
export const PANEL_READ_NAMES = [
  "computers.resources",
  "quota.snapshot",
  "tasks.board",
  "tasks.detail",
  "tasks.search",
  "tasks.asks",
  "feed.recent",
  "forge.changes",
  "automation.list",
  "automation.kept",
  "batches.list",
  "knowledge.collections",
  "knowledge.graph",
  "knowledge.concepts",
  "knowledge.directions",
  "knowledge.findings",
  "knowledge.entry",
  "knowledge.direction",
  "settings.current",
] as const;
