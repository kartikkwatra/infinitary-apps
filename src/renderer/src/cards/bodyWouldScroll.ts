import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/**
 * What each folding row of a card gives its body while it is folded, by the
 * element that folds. Every row judges with all of them back, so two rows
 * never hand each other the room that unfolds them again.
 */
const given = new WeakMap<HTMLElement, Map<HTMLElement, number>>();

/**
 * Whether the card's body would scroll with the card's folding rows whole:
 * its file rows (#627) and a merge card's fact strip. It compares what the
 * body's content and the rows over it need with the room they would have, the
 * card grown to its cap. Folded, that room is what they have now and the
 * card's growth, less what the folded rows gave up, so a fold never gives the
 * body the room that would unfold it again and the layout cannot loop. `row`
 * names the element around `root` whose height the fold changes.
 */
export function useBodyWouldScroll(
  root: RefObject<HTMLElement | null>,
  row: string,
  enabled: boolean,
): boolean {
  const [short, setShort] = useState(false);
  const shortNow = useRef(false);
  const wholeHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const folding = root.current?.closest<HTMLElement>(row);
    const card = root.current?.closest<HTMLElement>("[data-response-card]");
    const middle = card?.querySelector<HTMLElement>(":scope > [data-card-middle]");
    const body = middle?.querySelector<HTMLElement>(":scope > [data-card-body]");
    if (!enabled || !card || !folding || !middle || !body) return;
    const all = given.get(card) ?? new Map<HTMLElement, number>();
    given.set(card, all);
    const decide = () => {
      const height = folding.offsetHeight;
      if (!shortNow.current) wholeHeight.current = height;
      all.set(
        folding,
        shortNow.current ? Math.max(0, (wholeHeight.current ?? height) - height) : 0,
      );
      let taken = 0;
      for (const each of all.values()) taken += each;
      const room = middle.clientHeight + growthRoom(card) - taken;
      const next = middleNeeds(middle, body) > room + 1;
      shortNow.current = next;
      setShort(next);
    };
    decide();
    const observer = new ResizeObserver(decide);
    const watch = () => {
      observer.disconnect();
      for (const element of [folding, middle, ...middle.children, ...body.children])
        observer.observe(element);
    };
    watch();
    // A body's own lines come and go (its error, its frame), and each is watched.
    const added = new MutationObserver(() => {
      watch();
      decide();
    });
    added.observe(body, { childList: true });
    return () => {
      all.delete(folding);
      observer.disconnect();
      added.disconnect();
    };
  }, [root, row, enabled]);
  return enabled && short;
}

/**
 * How much taller the card may still grow: its own cap, or the surface's
 * that holds it, less its height now. A cap given as a share of a parent
 * says nothing on its own, so only one in pixels counts.
 */
function growthRoom(card: HTMLElement): number {
  for (let at: HTMLElement | null = card; at && at !== document.body; at = at.parentElement) {
    const cap = getComputedStyle(at).maxHeight;
    if (cap.endsWith("px")) return Math.max(0, Number.parseFloat(cap) - at.offsetHeight);
  }
  return 0;
}

/** The height the middle's parts ask for: each line above the body, then the body's content and air. */
function middleNeeds(middle: HTMLElement, body: HTMLElement): number {
  let above = 0;
  for (const child of middle.children)
    if (child !== body) above += (child as HTMLElement).offsetHeight;
  const style = getComputedStyle(body);
  const air =
    Number.parseFloat(style.marginTop) +
    Number.parseFloat(style.paddingTop) +
    Number.parseFloat(style.paddingBottom);
  const first = body.firstElementChild as HTMLElement | null;
  const last = body.lastElementChild as HTMLElement | null;
  if (!first || !last) return above + air;
  // Offsets, not boxes: a body's entrance moves its frame with a transform.
  const content =
    last.offsetTop +
    last.offsetHeight +
    Number.parseFloat(getComputedStyle(last).marginBottom) -
    (first.offsetTop - Number.parseFloat(getComputedStyle(first).marginTop));
  return above + air + content;
}
