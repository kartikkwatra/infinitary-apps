import { useCallback } from "react";
import { leadGaveWay, leadHeight } from "../design/cards/cardLead";

/**
 * In-session reading places, like reply drafts; never saved across a restart.
 * Each keeps how much of its scroll was the title and the lines under it, so
 * one saved before a revision changed those lines still finds its words.
 */
const places = new Map<string, { top: number; lead: number }>();

/** Where an element sits in the page's layout, which a card's entrance scaling it never changes. */
function layoutTop(element: HTMLElement): number {
  let top = 0;
  for (let at: HTMLElement | null = element; at; at = at.offsetParent as HTMLElement | null)
    top += at.offsetTop;
  return top;
}

/** How much of its card stands above the body's words: the head, and the title's rows, which scroll with them. */
function headHeight(body: HTMLElement): number {
  const card = body.closest<HTMLElement>("[data-response-card]");
  return (card ? layoutTop(body) - layoutTop(card) : 0) + leadHeight(body);
}

/**
 * A remounted card waits for its body to draw before restoring the saved
 * reading place. Only a `shown` copy is where the captain reads: the stage
 * prepares a live card's successor unseen and bare, with less room to
 * scroll, so a prepared or leaving copy saves nothing and its restore stays
 * pending - a restore its final height cuts short is not the captain's place
 * (INF-2043). Showing the copy restores the place again.
 *
 * A revision can add a line under the card's title, such as Revised, or take
 * one off. The words then start lower or higher, so the body scrolls by as
 * much from where it last stood and the words being read stay where they are
 * in the window, as they do on the phones. Counting from there makes the
 * browser's own scroll anchoring, which may have moved it already, change
 * nothing. A change of the body's width sets its words anew and moves nothing.
 */
export function useCardReadingPlace(id: string, shown = true) {
  return useCallback(
    (body: HTMLDivElement | null) => {
      if (!body) return;
      const saved = places.get(id);
      const wanted = () => (saved ? Math.max(0, saved.top + leadHeight(body) - saved.lead) : 0);
      let restored = saved === undefined;
      // Where the last restore left the body: its end, while the body is too
      // short to hold the place, as when a fold read last visit is closed now.
      let left: number | undefined;
      // The body's scroll as its newest scroll left it.
      let stood = body.scrollTop;
      let head = headHeight(body);
      let width = body.clientWidth;
      // A person who scrolls before the saved place is reachable keeps the place they chose.
      const taken = () => {
        restored = true;
      };
      // Their wheel, trackpad and keys over the body's frame reach the frame's
      // own page, never these listeners, so their scroll is read from where it
      // put the body: above where the restore left it, which a body cut short
      // by its own end never is. A scroll to the top drops the edge fade's
      // attribute, and the restore that change runs must not put the body
      // back at its end, or its top can never be read.
      const moved = () =>
        shown &&
        left !== undefined &&
        body.scrollTop < Math.min(left, body.scrollHeight - body.clientHeight) - 1;
      const restore = () => {
        if (restored) return;
        if (moved()) {
          taken();
          return;
        }
        const top = wanted();
        body.scrollTop = top;
        left = body.scrollTop;
        stood = left;
        if (!shown || left < top - 1) return;
        restored = true;
        // A task record draws its head and words together, and this runs before
        // the resize that reports it: the place already counts that head.
        head = headHeight(body);
        width = body.clientWidth;
      };
      const keep = () => {
        if (!restored && moved()) taken();
        stood = body.scrollTop;
        if (!shown || !restored) return;
        // A title the host scrolled up for want of room is no place a person chose.
        if (stood > 0 && !leadGaveWay(body)) places.set(id, { top: stood, lead: leadHeight(body) });
        else places.delete(id);
      };
      const follow = () => {
        const grown = headHeight(body) - head;
        const rewrapped = body.clientWidth !== width;
        head += grown;
        width = body.clientWidth;
        if (grown && shown && restored && !rewrapped && stood > 0 && !leadGaveWay(body)) {
          body.scrollTop = stood + grown;
          stood = body.scrollTop;
        }
      };
      const resize = new ResizeObserver(() => {
        follow();
        restore();
      });
      resize.observe(body);
      for (const row of body.children) resize.observe(row);
      const changes = new MutationObserver(restore);
      changes.observe(body, { childList: true, subtree: true, attributes: true });
      body.addEventListener("scroll", keep, { passive: true });
      body.addEventListener("wheel", taken, { passive: true });
      body.addEventListener("touchmove", taken, { passive: true });
      body.addEventListener("keydown", taken);
      restore();
      return () => {
        keep();
        resize.disconnect();
        changes.disconnect();
        body.removeEventListener("scroll", keep);
        body.removeEventListener("wheel", taken);
        body.removeEventListener("touchmove", taken);
        body.removeEventListener("keydown", taken);
      };
    },
    [id, shown],
  );
}

/** A place saved under a namespace is for an entry that is not a live stack card. */
const OWN_PLACE = /^(record|past|conversation):/;

/** A task record's reading place; the stack never retires it. */
export const recordReadingPlaceId = (taskId: string) => `record:${taskId}`;

/** A past card's reading place; the stack never retires it. */
export const pastReadingPlaceId = (cardId: string) => `past:${cardId}`;

/** The record sections the captain left open, per task, for this session only. */
export const recordOpenSections = new Map<string, string[]>();

/** Closing a record or past card ends its visit: reopening starts at the top and compact. */
export function forgetReadingPlace(id: string): void {
  places.delete(id);
  if (id.startsWith("record:")) recordOpenSections.delete(id.slice("record:".length));
}

/** Retire reading places only when their open cards leave the saved stack. */
export function retainCardReadingPlaces(ids: ReadonlySet<string>): void {
  for (const id of places.keys()) if (!OWN_PLACE.test(id) && !ids.has(id)) places.delete(id);
}
