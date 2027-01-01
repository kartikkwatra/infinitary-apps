import { expect } from "vitest";

/**
 * How a popover's growth reads in a browser test (design skill, Motion:
 * "Popovers ... grow from their button's centre"; `usePopoverPresence`).
 */

/** Holds the running move of the panel at `selector` at its first frame, before one is painted. */
export const firstFrame = (selector: string, part: Element, mutations: MutationObserverInit) =>
  new Promise<{ panel: HTMLElement; move: Animation | undefined; at: DOMRect }>((done) => {
    const watch = new MutationObserver(() => {
      const panel = document.querySelector<HTMLElement>(selector);
      if (!panel) return;
      watch.disconnect();
      const [move] = panel.getAnimations();
      move?.pause();
      if (move) move.currentTime = 0;
      done({ panel, move, at: panel.getBoundingClientRect() });
    });
    watch.observe(part, mutations);
  });

/** Opens the panel at `selector` and expects its first frame scaled about `from`; answers with where it rests. */
export async function expectGrownFrom(
  selector: string,
  from: { x: number; y: number },
  open: () => unknown,
): Promise<{ panel: HTMLElement; rest: DOMRect }> {
  const opening = firstFrame(selector, document.body, { childList: true });
  await open();
  const { panel, move, at } = await opening;
  move?.finish();
  const rest = panel.getBoundingClientRect();
  const pop = Number.parseFloat(getComputedStyle(panel).getPropertyValue("--scale-pop"));
  expect(pop).toBeLessThan(1);
  expect(Math.abs(at.x - (from.x + pop * (rest.x - from.x)))).toBeLessThan(1.5);
  expect(Math.abs(at.y - (from.y + pop * (rest.y - from.y)))).toBeLessThan(1.5);
  return { panel, rest };
}

/** The centre of a popover's button. */
export function centreOf(button: Element): { x: number; y: number } {
  const box = button.getBoundingClientRect();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
