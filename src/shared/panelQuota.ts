import type {
  PanelQuotaProvider,
  PanelQuotaSnapshot,
  PanelQuotaWindow,
} from "./personal/contracts.ts";
import type { QuotaProviderView, QuotaSnapshotView, QuotaWindowView } from "./quota.ts";

/**
 * What a panel or a card granted `quota.snapshot` is handed: exactly
 * `PanelQuotaSnapshot`, built field by field. The account's internal id, the
 * identity the provider reports (an email or an organization), credits, saved
 * resets and the sensor's machine reasons stay on the reading Settings draws.
 * Naming what a panel keeps, rather than what it loses, keeps a field later
 * added to the reading away from panels until the panel contract names it.
 * The account is named by `panelAccountLabel` alone: `accountLabel` is a
 * Claude account's sign-in email, so a row the home never named reaches a
 * panel with no account name rather than that one.
 */
export function panelQuotaSnapshot(view: QuotaSnapshotView | null): PanelQuotaSnapshot {
  if (!view) return null;
  return { fetchedAt: view.fetchedAt, providers: view.providers.map(panelQuotaProvider) };
}

function panelQuotaProvider(row: QuotaProviderView): PanelQuotaProvider {
  return {
    provider: row.provider,
    label: row.label,
    ...(row.panelAccountLabel === undefined ? {} : { accountLabel: row.panelAccountLabel }),
    ...(row.plan === undefined ? {} : { plan: row.plan }),
    status: row.status,
    stale: row.stale,
    ...(row.measuredAt === undefined ? {} : { measuredAt: row.measuredAt }),
    ...(row.detail === undefined ? {} : { detail: row.detail }),
    windows: row.windows.map(panelQuotaWindow),
  };
}

function panelQuotaWindow(window: QuotaWindowView): PanelQuotaWindow {
  return {
    id: window.id,
    label: window.label,
    ...(window.percentRemaining === undefined ? {} : { percentRemaining: window.percentRemaining }),
    ...(window.pace === undefined ? {} : { pace: window.pace }),
    ...(window.resetText === undefined ? {} : { resetText: window.resetText }),
    ...(window.resetsAtMs === undefined ? {} : { resetsAtMs: window.resetsAtMs }),
    ...(window.windowSeconds === undefined ? {} : { windowSeconds: window.windowSeconds }),
  };
}
