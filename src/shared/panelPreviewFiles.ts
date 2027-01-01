/** What a shared panel's pictures are called: one a theme, as the registry reads them (scripts/registry/inside.mjs). */

export const PANEL_PREVIEW_THEMES = ["dark", "light"] as const;
export type PanelPreviewTheme = (typeof PANEL_PREVIEW_THEMES)[number];

/** A picture's file at the top of the panel's folder. */
export function panelPreviewFile(theme: PanelPreviewTheme): `preview-${PanelPreviewTheme}.png` {
  return `preview-${theme}.png`;
}
