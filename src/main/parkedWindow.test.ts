import type { ParkedWindow } from "@shared/channels/shell";
import type { Rectangle } from "electron";
import { describe, expect, it } from "vitest";
import { followParkedWindow, parkedWindow } from "./parkedWindow";

// INF-21934's approved plan, the captain's "Yes, stop at once when parked":
// the figures stop while no display shows more of the window than a thin
// strip, and keep moving in a window dragged mostly off an edge while a
// person can see the crew (docs/renderer.md, "When the figures can be seen").

type Display = { bounds: Rectangle; workArea: Rectangle };

/** A 14-inch MacBook Pro's built-in display, its Dock hidden and its work area below the menu bar. */
const BUILT_IN: Display = {
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 33, width: 1512, height: 949 },
};
/** A 27-inch display to its right, standing 300 points higher. */
const RIGHT: Display = {
  bounds: { x: 1512, y: -300, width: 2560, height: 1440 },
  workArea: { x: 1512, y: -267, width: 2560, height: 1407 },
};
/** The built-in display with a Dock 79 points tall at the bottom. */
const BOTTOM_DOCK: Display = {
  ...BUILT_IN,
  workArea: { x: 0, y: 33, width: 1512, height: 870 },
};
const SIZE = { width: 1492, height: 922 };
/** Where AeroSpace left the captain's window: 1 point wide and 32 tall on the built-in display. */
const AEROSPACE = { x: 1511, y: 950, ...SIZE };
const SHOWN = { x: 10, y: 43, ...SIZE };

const readAt = (bounds: Rectangle, displays: Display[], chromiumPlatform = "") =>
  parkedWindow(
    { isDestroyed: () => false, getBounds: () => bounds },
    { getAllDisplays: () => displays },
    chromiumPlatform,
  ).parked;

describe("whether the window is parked", () => {
  it("is parked at the corner where AeroSpace leaves it", () => {
    expect(readAt(AEROSPACE, [BUILT_IN])).toBe(true);
    expect(readAt(SHOWN, [BUILT_IN])).toBe(false);
  });

  it("is parked when all but a point of the strip stands behind a Dock on the right", () => {
    const besideDock = {
      ...BUILT_IN,
      workArea: { ...BUILT_IN.workArea, width: 1512 - 64 },
    };
    expect(readAt({ x: 1447, y: 950, ...SIZE }, [besideDock])).toBe(true);
  });

  it("stands on a display from 8 points of it on, past each edge a drag can take it", () => {
    const right = (left: number) => ({ x: 1512 - left, y: 43, ...SIZE });
    const left = (left: number) => ({ x: left - SIZE.width, y: 43, ...SIZE });
    const bottom = (left: number) => ({ x: 10, y: 982 - left, ...SIZE });
    for (const past of [right, left, bottom]) {
      expect(readAt(past(7), [BUILT_IN])).toBe(true);
      expect(readAt(past(8), [BUILT_IN])).toBe(false);
    }
  });

  // The Dock covers only the middle of its band, so the crew still shows on both sides of it.
  it("stands on a display while its top shows beside a Dock at the bottom, and is parked where AeroSpace leaves it there", () => {
    expect(readAt({ x: 10, y: 910, ...SIZE }, [BOTTOM_DOCK])).toBe(false);
    expect(readAt({ x: 10, y: 975, ...SIZE }, [BOTTOM_DOCK])).toBe(true);
    expect(readAt({ x: 1511, y: 902, ...SIZE }, [BOTTOM_DOCK])).toBe(true);
  });

  it("stands on a display while any one of several shows it", () => {
    // Parked at the built-in display's corner, the window lies across the display beside it.
    expect(readAt(AEROSPACE, [BUILT_IN, RIGHT])).toBe(false);
    expect(readAt({ x: 4071, y: 1108, ...SIZE }, [BUILT_IN, RIGHT])).toBe(true);
  });

  it("is never parked where the computer cannot tell: a Wayland desktop, or no display listed", () => {
    expect(readAt(AEROSPACE, [BUILT_IN], "wayland")).toBe(false);
    expect(readAt(SHOWN, [])).toBe(false);
  });

  // Checked at every place: the window is parked exactly while no 8 by 8
  // point square of it lies on one display, the band of a Dock on the left or
  // right left out.
  it("is parked exactly while no 8 by 8 square of it lies on one display, at every place around one and two displays", () => {
    const window = { width: 20, height: 14 };
    const bare = (x: number, y: number, width: number, height: number): Display => ({
      bounds: { x, y, width, height },
      workArea: { x, y, width, height },
    });
    const first = bare(0, 0, 30, 20);
    const arrangements: Record<string, Display[]> = {
      alone: [first],
      "Dock at the bottom": [{ ...first, workArea: { x: 0, y: 2, width: 30, height: 9 } }],
      "Dock on the right": [{ ...first, workArea: { x: 0, y: 2, width: 21, height: 18 } }],
      right: [first, bare(30, -6, 24, 18)],
      left: [first, bare(-24, 5, 24, 18)],
      above: [first, bare(9, -18, 24, 18)],
      below: [first, bare(-7, 20, 24, 18)],
      corner: [first, bare(30, 20, 24, 18)],
    };
    const inside = (x: number, y: number, { bounds, workArea }: Display) =>
      x >= workArea.x &&
      x < workArea.x + workArea.width &&
      y >= bounds.y &&
      y < bounds.y + bounds.height;
    let places = 0;
    for (const [name, displays] of Object.entries(arrangements)) {
      for (let x = -46; x <= 56; x += 1) {
        for (let y = -34; y <= 40; y += 1) {
          let shows = false;
          for (let dx = 0; dx <= window.width - 8 && !shows; dx += 1)
            for (let dy = 0; dy <= window.height - 8 && !shows; dy += 1)
              shows = displays.some(
                (display) =>
                  inside(x + dx, y + dy, display) && inside(x + dx + 7, y + dy + 7, display),
              );
          places += 1;
          if (readAt({ x, y, ...window }, displays) === shows)
            expect.fail(`${name}, window at ${x}, ${y}: a square shows: ${shows}, yet read alike`);
        }
      }
    }
    expect(places).toBe(8 * 103 * 75);
  });
});

describe("telling the page", () => {
  function followed(chromiumPlatform = "") {
    let bounds: Rectangle = SHOWN;
    let arranged = [BUILT_IN];
    const heard = new Map<string, () => void>();
    const told: ParkedWindow[] = [];
    const displays = {
      getAllDisplays: () => arranged,
      on: (event: string, listener: () => void) => heard.set(event, listener),
      off: (event: string) => heard.delete(event),
    };
    const win = {
      isDestroyed: () => false,
      getBounds: () => bounds,
      on: (event: string, listener: () => void) => heard.set(event, listener),
      once: (event: string, listener: () => void) => heard.set(event, listener),
    };
    followParkedWindow(win, displays, chromiumPlatform, (parked) => told.push(parked));
    return {
      told,
      heard,
      move: (to: Rectangle) => {
        bounds = to;
        heard.get("move")?.();
      },
      arrange: (event: string, to: Display[]) => {
        arranged = to;
        heard.get(event)?.();
      },
    };
  }

  it("tells the park and the return once each, on the move itself", () => {
    const window = followed();
    window.move({ ...SHOWN, x: 400 });
    expect(window.told).toEqual([]);
    window.move(AEROSPACE);
    expect(window.told).toEqual([{ parked: true }]);
    window.move({ ...AEROSPACE, y: 951 });
    expect(window.told).toEqual([{ parked: true }]);
    window.move(SHOWN);
    expect(window.told).toEqual([{ parked: true }, { parked: false }]);
  });

  it("follows a display that comes, goes or changes under a window that stays put", () => {
    const window = followed();
    window.move(AEROSPACE);
    window.arrange("display-added", [BUILT_IN, RIGHT]);
    expect(window.told.at(-1)).toEqual({ parked: false });
    window.arrange("display-removed", [BUILT_IN]);
    expect(window.told.at(-1)).toEqual({ parked: true });
    window.arrange("display-metrics-changed", [
      {
        bounds: { x: 0, y: 0, width: 1800, height: 1169 },
        workArea: { x: 0, y: 25, width: 1800, height: 1144 },
      },
    ]);
    expect(window.told.at(-1)).toEqual({ parked: false });
  });

  it("stops hearing the displays once the window closed", () => {
    const window = followed();
    window.heard.get("closed")?.();
    for (const event of ["display-added", "display-removed", "display-metrics-changed"])
      expect(window.heard.has(event)).toBe(false);
  });
});
