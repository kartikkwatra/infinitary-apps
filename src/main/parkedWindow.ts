import type { ParkedWindow } from "@shared/channels/shell";
import type { Rectangle } from "electron";

/**
 * Whether the window is parked: no display shows more of it than a thin
 * strip (docs/renderer.md, "When the figures can be seen"). macOS lets no
 * program move a window wholly off the displays, so a window manager that
 * keeps workspaces of its own, such as AeroSpace, leaves an edge of each put
 * away window on one, and Chromium still marks that window's page visible.
 */

/**
 * A strip thinner than this many points is one nobody sees the crew in. The
 * window managers that park windows leave 1 (AeroSpace, PaperWM) or 5
 * (Paneru) by default, and a crewmate's own mark is 13 across at rest, so a
 * strip a person drags the window down to and still sees one in is wider.
 */
export const THIN_STRIP = 8;

export type ParkingWindow = {
  isDestroyed(): boolean;
  getBounds(): Rectangle;
  // biome-ignore lint/suspicious/noExplicitAny: BrowserWindow types each event's listener on its own
  on(event: any, listener: () => void): unknown;
  once(event: "closed", listener: () => void): unknown;
};

type Shown = { bounds: Rectangle; workArea: Rectangle };

export type Displays = {
  getAllDisplays(): Shown[];
  // biome-ignore lint/suspicious/noExplicitAny: Screen types each event's listener on its own
  on(event: any, listener: () => void): unknown;
  // biome-ignore lint/suspicious/noExplicitAny: Screen types each event's listener on its own
  off(event: any, listener: () => void): unknown;
};

/** How far two spans of one axis overlap; negative when they stand apart. */
function overlap(from: number, length: number, otherFrom: number, otherLength: number): number {
  return Math.min(from + length, otherFrom + otherLength) - Math.max(from, otherFrom);
}

/**
 * Width is read against each display's work area: AeroSpace parks at the work
 * area's corner, so with the Dock on that side the rest of the strip runs on
 * behind the Dock. Height is read against the whole display: a Dock at the
 * bottom covers only the middle of its band, so a window dragged down into it
 * still shows beside the Dock, and a parked strip is thin across anyway.
 */
function parkedAt(window: Rectangle, displays: readonly Shown[]): boolean {
  return !displays.some(
    ({ bounds, workArea }) =>
      overlap(window.x, window.width, workArea.x, workArea.width) >= THIN_STRIP &&
      overlap(window.y, window.height, bounds.y, bounds.height) >= THIN_STRIP,
  );
}

/**
 * A Wayland desktop tells no window where it stands, and a computer that
 * lists no display tells nothing either: there no window reads as parked.
 */
export function parkedWindow(
  win: Pick<ParkingWindow, "isDestroyed" | "getBounds">,
  displays: Pick<Displays, "getAllDisplays">,
  chromiumPlatform: string,
): ParkedWindow {
  if (chromiumPlatform === "wayland" || win.isDestroyed()) return { parked: false };
  const shown = displays.getAllDisplays();
  return { parked: shown.length > 0 && parkedAt(win.getBounds(), shown) };
}

/** Tells each change, as the window moves or the displays do; the page reads where it starts itself. */
export function followParkedWindow(
  win: ParkingWindow,
  displays: Displays,
  chromiumPlatform: string,
  tell: (parked: ParkedWindow) => void,
): void {
  if (chromiumPlatform === "wayland") return;
  let { parked } = parkedWindow(win, displays, chromiumPlatform);
  const read = () => {
    if (win.isDestroyed()) return;
    const now = parkedWindow(win, displays, chromiumPlatform);
    if (now.parked === parked) return;
    parked = now.parked;
    tell(now);
  };
  for (const event of ["move", "resize", "show", "restore"]) win.on(event, read);
  const changes = ["display-added", "display-removed", "display-metrics-changed"];
  for (const event of changes) displays.on(event, read);
  win.once("closed", () => {
    for (const event of changes) displays.off(event, read);
  });
}
