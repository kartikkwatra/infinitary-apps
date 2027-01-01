import type { OverlayBox } from "@shared/cardOverlay";

/**
 * The boxes the overlay's page draws, for the panel's window shape on
 * Windows (docs/card-overlay.md, "On Windows"): each element that is not
 * the panel's own clear area (`clear`) and sits directly in it - the card,
 * its peeks, the pager's controls, the message box, the hide button, a
 * menu the page opens over them. A box with no size, such as one laid out
 * with `display: contents`, gives its children's boxes instead, and so does
 * one that is hidden, such as the stack while a pressed card waits unseen.
 */
export function drawnBoxes(clear: string, root: Element = document.body): OverlayBox[] {
  const boxes: OverlayBox[] = [];
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      if (child.matches(clear)) {
        visit(child);
        continue;
      }
      const { x, y, width, height } = child.getBoundingClientRect();
      const seen = child.checkVisibility({ visibilityProperty: true });
      if (seen && width > 0 && height > 0) boxes.push({ x, y, width, height });
      else visit(child);
    }
  };
  visit(root);
  return boxes;
}

function sameBoxes(a: readonly OverlayBox[], b: readonly OverlayBox[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (box, index) =>
        box.x === b[index]?.x &&
        box.y === b[index]?.y &&
        box.width === b[index]?.width &&
        box.height === b[index]?.height,
    )
  );
}

/**
 * Tells the main process the page's boxes whenever they change: on each
 * change to the page, a resize, and every frame while an animation or
 * transition plays, since Windows draws nothing outside the shape and a
 * card easing in would otherwise be cut. Nothing runs between changes.
 * `now()` tells the current boxes at once, as the page tells it is ready,
 * so the panel shows with its shape. Answers how to stop.
 */
export function followOverlayShape(
  clear: string,
  tell: (boxes: OverlayBox[]) => void,
): { now: () => void; stop: () => void } {
  let told: OverlayBox[] | null = null;
  let frame = 0;
  const now = () => {
    const boxes = drawnBoxes(clear);
    if (told && sameBoxes(told, boxes)) return;
    told = boxes;
    tell(boxes);
  };
  const step = () => {
    frame = 0;
    now();
    if (document.getAnimations().length > 0) frame = requestAnimationFrame(step);
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(step);
  };
  const mutations = new MutationObserver(schedule);
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true });
  const sizes = new ResizeObserver(schedule);
  sizes.observe(document.documentElement);
  window.addEventListener("resize", schedule);
  document.addEventListener("transitionrun", schedule, true);
  document.addEventListener("animationstart", schedule, true);
  schedule();
  return {
    now,
    stop: () => {
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect();
      sizes.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionrun", schedule, true);
      document.removeEventListener("animationstart", schedule, true);
    },
  };
}
