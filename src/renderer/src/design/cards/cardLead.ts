import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * The rows that open a card's scroller - its title and the lines under it
 * (`data-card-lead` in ResponseCard) - and what each reader of that scroller
 * needs to know of them.
 */

/** What a card too short for its title keeps of its body: one whole line, with the air over it. A frame out of sight never draws. */
const BODY_KEEPS_PX = 32;

/** Where the host itself scrolled a body, for a card too short to show its title and its words. */
const placed = new WeakMap<HTMLElement, number>();

/** Whether a body stands where the host put it: nobody has scrolled it since. */
export function leadGaveWay(body: HTMLElement): boolean {
  const at = placed.get(body) ?? 0;
  return at > 0 && Math.abs(body.scrollTop - at) < 1;
}

/** How much of what a body scrolls is the title and the lines under it. */
export function leadHeight(body: HTMLElement): number {
  return body.querySelector<HTMLElement>(":scope > [data-card-lead]")?.offsetHeight ?? 0;
}

/**
 * Whether the whole title has scrolled out of sight. A card too short for
 * the title and any of its body starts with the title scrolled up, and gets
 * it back when it has the room, until a person scrolls it themselves.
 */
export function useTitleAway(leadRef: RefObject<HTMLElement | null>): boolean {
  const [away, setAway] = useState(false);
  // Every render: the lead comes with the card's chrome, around a body already drawn.
  useLayoutEffect(() => {
    const lead = leadRef.current;
    const body = lead?.parentElement;
    if (!lead || !body) {
      setAway(false);
      return;
    }
    const read = () => {
      const title = lead.querySelector("[data-card-title]")?.getBoundingClientRect();
      setAway(
        title !== undefined &&
          title.height > 0 &&
          title.bottom <= body.getBoundingClientRect().top + 0.5,
      );
    };
    const giveWay = () => {
      if (Math.abs(body.scrollTop - (placed.get(body) ?? 0)) < 1) {
        const top = Math.max(0, lead.offsetHeight + BODY_KEEPS_PX - body.clientHeight);
        if (Math.abs(body.scrollTop - top) >= 1) body.scrollTop = top;
        placed.set(body, body.scrollTop);
      }
      read();
    };
    giveWay();
    const observer = new ResizeObserver(giveWay);
    observer.observe(body);
    for (const child of body.children) observer.observe(child);
    body.addEventListener("scroll", read, { passive: true });
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", read);
    };
  });
  return away;
}
