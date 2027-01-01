import { WINDOW_MATERIAL_ATTRIBUTE } from "@shared/windowMaterial";

/**
 * Turns the running window truly solid while its page covers it whole, and
 * see-through again before the page lets anything through
 * (docs/translucent-window.md, "Truly solid"). Painting the page alone saves
 * nothing: macOS goes on blurring the desktop beneath it.
 */

/** The page and window as the switch reads and moves them. */
export type SolidPage = {
  /** Whether the page is to cover the window whole: a 100% wash, or Reduce transparency. */
  covers: () => boolean;
  /** The body's fades still running; each settles once it ended or gave way to another. */
  fades: () => Promise<unknown>[];
  /** Holds the body opaque, whatever the wash says. */
  hold: (on: boolean) => void;
  /** Asks the main process for a solid or a see-through window; answered once it switched. */
  ask: (solid: boolean) => Promise<unknown>;
};

/** Answers what to call after each change to what the page covers. */
export function solidSwitch(page: SolidPage): () => void {
  // True from the ask on, not from its answer: a refused ask may still have switched.
  let maybeSolid = false;
  let running = false;

  async function settle(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (page.covers() !== maybeSolid) {
        if (maybeSolid) {
          await page.ask(false);
          maybeSolid = false;
          page.hold(false);
          continue;
        }
        const fades = page.fades();
        if (fades.length > 0) {
          await Promise.allSettled(fades);
          continue;
        }
        page.hold(true);
        maybeSolid = true;
        await page.ask(true);
      }
    } catch {
      // The page stays held opaque over a window it cannot tell; the next change asks again.
    } finally {
      // In the same step as the loop's last look, so no change falls between them.
      running = false;
    }
  }

  return () => void settle();
}

const SOLID_ATTRIBUTE = "data-window-solid";
const REDUCE_TRANSPARENCY = "(prefers-reduced-transparency: reduce)";

let washShown = 0;
let changed: (() => void) | null = null;

function followThisWindow(): () => void {
  const root = document.documentElement;
  // Every other window is solid from the start, or see-through for good (the card overlay's).
  if (root.getAttribute(WINDOW_MATERIAL_ATTRIBUTE) !== "translucent") return () => {};
  const reduced = window.matchMedia(REDUCE_TRANSPARENCY);
  const settle = solidSwitch({
    covers: () => washShown === 100 || reduced.matches,
    fades: () =>
      document.body
        .getAnimations()
        .filter(
          (animation) =>
            animation instanceof CSSTransition &&
            animation.transitionProperty === "background-color",
        )
        .map((animation) => animation.finished),
    hold: (on) => root.toggleAttribute(SOLID_ATTRIBUTE, on),
    ask: (solid) => window.infinitary.app.solidWindow(solid),
  });
  reduced.addEventListener("change", settle);
  return settle;
}

/** The one writer of the wash the body paints (design/styles.css). */
export function paintWash(strength: number): void {
  document.documentElement.style.setProperty("--wash-strength", `${strength}%`);
  washShown = strength;
  changed ??= followThisWindow();
  changed();
}
